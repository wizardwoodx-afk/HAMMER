/**
 * SelfImpulse — the zero-screenshot action planner.
 *
 * Resolves model intents to concrete element refs against the unified
 * accessibility tree (never pixels), classifies every step's consequence
 * class, and decides which steps can run in the background without
 * stealing the user's cursor or window focus.
 *
 * Scoring is a real, inspectable pipeline: role affinity, name-token
 * overlap, state penalties and position tiebreaks, each with a stated
 * weight. Destructive-pattern classification covers the irreversible
 * keywords the batch inspector gates behind `ask`.
 */
import { SelfImpulseError } from '../sovereign-support/contracts'
import type { A11yElement, A11yStep } from '@shared/sovereign'
import type { A11yElementAction } from './tree'
import { findByRole, focusableElements } from './tree'

// ---------------------------------------------------------------------------
// Intents
// ---------------------------------------------------------------------------

/** What the model wants done, in tree terms. */
export interface PlannerIntent {
  /** Desired unified role (`button`, `text_field`, `link`…), or `null` for any. */
  role: string | null
  /** Name the element should carry (fuzzy token match). */
  name: string
  /** The action to perform on the resolved element. */
  action: A11yElementAction
  /** Text to type, for `set_value`. */
  text?: string
  /** Fallback element ref when the model already resolved one. */
  preferredRef?: string
}

/** Why a resolution won — the explainability record. */
export interface PlannerResolutionDetail {
  /** Candidate refs considered, in ranked order. */
  candidates: Array<{ ref: string; score: number }>
  /** Whether the preferred ref short-circuited scoring. */
  preferred: boolean
}

export interface PlannerResult {
  step: A11yStep
  detail: PlannerResolutionDetail
}

// ---------------------------------------------------------------------------
// Scoring primitives
// ---------------------------------------------------------------------------

/**
 * Role affinity matrix: how strongly `desired` matches `actual`. Exact is
 * 1.0; family matches (text_field ↔ search_box, button family, list
 * family) are partial; everything else scores by shared prefix only.
 */
const ROLE_FAMILY: ReadonlyArray<readonly string[]> = [
  ['text_field', 'search_box', 'password_field', 'text_area'],
  ['button', 'push_button', 'toggle_button'],
  ['checkbox', 'radio_button', 'switch'],
  ['combo_box', 'list_box', 'option', 'list_item'],
  ['link', 'hyperlink'],
  ['heading', 'paragraph', 'label'],
  ['table', 'table_row', 'table_cell', 'column_header'],
  ['dialog', 'alert_dialog'],
  ['slider', 'spin_button', 'progress_bar']
]

export function roleAffinity(desired: string, actual: string): number {
  if (desired === actual) return 1
  for (const family of ROLE_FAMILY) {
    const d = family.includes(desired)
    const a = family.includes(actual)
    if (d && a) return 0.8
  }
  // Shared prefix credit only for meaningful prefixes (≥ 4 chars).
  let shared = 0
  const n = Math.min(desired.length, actual.length)
  while (shared < n && desired[shared] === actual[shared]) shared += 1
  return shared >= 4 ? 0.3 * (shared / Math.max(desired.length, actual.length)) : 0
}

/** Normalize text for token matching: lowercase, digits kept, collapsed. */
export function normalizeTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, ' ')
    .split(/[\s_-]+/)
    .filter((t) => t.length > 0)
}

/** Jaccard overlap over normalized token sets. */
export function tokenOverlap(a: string, b: string): number {
  const ta = new Set(normalizeTokens(a))
  const tb = new Set(normalizeTokens(b))
  if (ta.size === 0 && tb.size === 0) return 0
  if (ta.size === 0 || tb.size === 0) return 0
  let inter = 0
  for (const t of ta) if (tb.has(t)) inter += 1
  return inter / (ta.size + tb.size - inter)
}

// ---------------------------------------------------------------------------
// Consequence classification
// ---------------------------------------------------------------------------

/** Irreversible-action name patterns, checked against element names. */
const IRREVERSIBLE_PATTERNS: ReadonlyArray<{ pattern: RegExp; why: string }> = [
  { pattern: /\b(delete|remove|trash)\b/i, why: 'delete-named element' },
  { pattern: /\b(submit|send|publish|post)\b/i, why: 'submits data off-machine' },
  { pattern: /\b(pay|purchase|checkout|buy|charge)\b/i, why: 'financial side effect' },
  { pattern: /\b(sign\s?out|log\s?out|revoke|disconnect)\b/i, why: 'session teardown' },
  { pattern: /\b(overwrite|reset|wipe|clear)\b/i, why: 'destructive overwrite' },
  { pattern: /\b(uninstall|disable|destroy|terminate)\b/i, why: 'destructive teardown' },
  { pattern: /\b(confirm|approve|accept)\b/i, why: 'commits a pending action' },
  { pattern: /\b(order|place\s+order)\b/i, why: 'binding order' },
  { pattern: /\b(invite|grant|promote)\b/i, why: 'changes access' },
  { pattern: /\b(transfer|withdraw|refund)\b/i, why: 'moves money' }
]

/**
 * Classify a step's consequence:
 * - `read_only` — focus/scroll only, no state change;
 * - `reversible` — set_value on editable fields, toggle/select with undo;
 * - `irreversible` — activation of destructive-named elements.
 */
export function classifyConsequence(step: Pick<A11yStep, 'action'>, element: A11yElement): A11yStep['consequence'] {
  if (step.action === 'focus' || step.action === 'scroll') return 'read_only'
  if (step.action === 'set_value' || step.action === 'toggle' || step.action === 'select') {
    for (const { pattern } of IRREVERSIBLE_PATTERNS) {
      if (pattern.test(element.name) || pattern.test(element.role)) return 'irreversible'
    }
    return 'reversible'
  }
  // activate / click on a destructive-named element is the risky path.
  for (const { pattern, why } of IRREVERSIBLE_PATTERNS) {
    if (pattern.test(element.name)) {
      void why
      return 'irreversible'
    }
  }
  if (element.role === 'link' || element.role === 'button' || element.role === 'push_button') {
    return 'reversible'
  }
  return 'reversible'
}

// ---------------------------------------------------------------------------
// Background execution truth table
// ---------------------------------------------------------------------------

/**
 * Whether a step can execute without stealing the user's cursor/focus on
 * the given platform. UIA (win32) exposes semantic Invoke/SetValue that
 * never move the cursor; AT-SPI actions run in-app on linux; AX (darwin)
 * must synthesize real events for clicks, so only value actions qualify.
 */
export function backgroundExecution(
  step: Pick<A11yStep, 'action'>,
  platform: NodeJS.Platform
): boolean {
  switch (platform) {
    case 'win32':
      return step.action !== 'click' // semantic invoke/set run headless.
    case 'linux':
      return step.action === 'set_value' || step.action === 'select' || step.action === 'toggle'
    case 'darwin':
      return step.action === 'set_value' || step.action === 'select'
    default:
      return false
  }
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/** The planner scoring weights, exposed for tests and tuning. */
export const PLANNER_WEIGHTS = {
  role: 0.35,
  name: 0.45,
  focusable: 0.10,
  position: 0.10
} as const

/** Resolve one intent to a step against the element tree. */
export function resolveStep(
  intent: PlannerIntent,
  elements: readonly A11yElement[],
  platform: NodeJS.Platform = process.platform
): PlannerResult {
  if (elements.length === 0) {
    throw new SelfImpulseError('NOT_FOUND', 'planner: the accessibility tree is empty')
  }

  // Preferred ref short-circuits: the model resolved the element already.
  if (intent.preferredRef !== undefined) {
    const el = elements.find((candidate) => candidate.ref === intent.preferredRef)
    if (el !== undefined && el.actions.includes(intent.action)) {
      return {
        step: buildStep(el, intent, platform),
        detail: { candidates: [{ ref: el.ref, score: 1 }], preferred: true }
      }
    }
    // A stale preferred ref (gone from the tree, or no longer exposing the
    // action) is a fallback, not a failure — normal resolution takes over.
  }

  const pool =
    intent.role !== null
      ? [...findByRole(elements, intent.role)]
      : intent.action === 'focus'
        ? focusableElements(elements)
        : [...elements]

  if (pool.length === 0) {
    throw new SelfImpulseError('NOT_FOUND', `planner: no elements with role '${String(intent.role)}'`)
  }

  const scored: Array<{ ref: string; score: number; element: A11yElement }> = []
  for (const el of pool) {
    const acts = el.actions.includes(intent.action)
    const actionBonus = acts ? 0 : -0.5 // candidate stays, but penalized.
    const roleScore = intent.role !== null ? roleAffinity(intent.role, el.role) : 0.5
    const nameScore = tokenOverlap(intent.name, el.name)
    const focusBonus = el.states.includes('focusable') ? 1 : 0
    const disabledPenalty = el.states.includes('disabled') ? -1 : 0
    // Position credit: earlier document order wins ties, decaying with rank.
    const order = elements.findIndex((e) => e.ref === el.ref)
    const positionScore = 1 - order / elements.length
    const score =
      PLANNER_WEIGHTS.role * roleScore +
      PLANNER_WEIGHTS.name * nameScore +
      PLANNER_WEIGHTS.focusable * focusBonus +
      PLANNER_WEIGHTS.position * positionScore +
      actionBonus +
      disabledPenalty
    scored.push({ ref: el.ref, score, element: el })
  }

  scored.sort((a, b) => b.score - a.score || a.ref.localeCompare(b.ref))
  const best = scored[0]
  if (best.score <= 0) {
    throw new SelfImpulseError('NOT_FOUND', `planner: no element matches ${intent.role ?? 'any'} '${intent.name}'`)
  }
  return {
    step: buildStep(best.element, intent, platform),
    detail: {
      candidates: scored.slice(0, 5).map((c) => ({ ref: c.ref, score: Number(c.score.toFixed(4)) })),
      preferred: false
    }
  }
}

function buildStep(el: A11yElement, intent: PlannerIntent, platform: NodeJS.Platform): A11yStep {
  const consequence = classifyConsequence(intent, el)
  return {
    elementRef: el.ref,
    action: intent.action,
    text: intent.action === 'set_value' ? (intent.text ?? '') : null,
    background: backgroundExecution(intent, platform),
    consequence
  }
}

/** Plan a multi-step sequence, deduplicating repeated element resolutions. */
export function planMultiStep(
  intents: readonly PlannerIntent[],
  elements: readonly A11yElement[],
  platform: NodeJS.Platform = process.platform
): { steps: A11yStep[]; details: PlannerResolutionDetail[] } {
  const steps: A11yStep[] = []
  const details: PlannerResolutionDetail[] = []
  for (const intent of intents) {
    const { step, detail } = resolveStep(intent, elements, platform)
    const dup = steps.some((s) => s.elementRef === step.elementRef && s.action === step.action)
    if (dup) continue // same element + same action twice in a row is noise.
    steps.push(step)
    details.push(detail)
  }
  return { steps, details }
}
