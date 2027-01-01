/**
 * Sequential chain execution and deterministic catalog-driven goal planning.
 */

import type { BrowserPageModel } from '../shared/apiContracts'
import type { BrowserTier } from '../shared/domainConstants'
import { domainError } from '../shared/wireErrors'
import type { SitePageIndexEntry } from './sites'
import { err, ok, type Result } from './types'

// ---------------------------------------------------------------------------
// Trace types
// ---------------------------------------------------------------------------

/** One instruction in a chain. */
export interface ChainStep {
  readonly instruction: string
}

/** Captured outcome of one chain step. */
export interface ChainStepResult {
  readonly index: number
  readonly instruction: string
  readonly ok: boolean
  readonly tier: BrowserTier | null
  readonly message: string
  readonly url: string
  readonly title: string | null
  readonly textPreview: string | null
  readonly extractedJson: string | null
  readonly humanTakeoverRequired: boolean
}

/** Accumulated outcome of a chain run. */
export interface ChainTrace {
  readonly sessionId: string
  readonly status: 'completed' | 'failed' | 'human_takeover'
  readonly stepResults: readonly ChainStepResult[]
  readonly finalUrl: string
  readonly pagesVisited: readonly string[]
}

/** Hard cap on chain length; a chain is a bounded procedure, not a loop. */
export const MAX_CHAIN_STEPS = 12

const NAVIGATE_STEP = /^(?:navigate|go)(?:\s+to)?\s+(https?:\/\/\S+)$/i
const EXTRACT_STEP = /^extract\s+/i

/** Minimal session state required before a chain may run. */
export interface ChainSessionState {
  readonly currentUrl: string
  readonly takeOverActive: boolean
}

/** Outcome of one executed step. */
export interface ChainStepExecution {
  readonly tier: BrowserTier | null
  readonly message: string
  readonly url: string
  readonly title: string | null
  readonly textPreview: string | null
  readonly extractedJson: string | null
  readonly humanTakeoverRequired: boolean
  readonly pageModel?: BrowserPageModel | null
}

/** Ports through which a chain drives a session; supplied by the caller. */
export interface ChainRunner {
  getSession(sessionId: string): Promise<Result<ChainSessionState>>
  navigate(sessionId: string, url: string): Promise<Result<ChainStepExecution>>
  act(sessionId: string, instruction: string, mode: 'act' | 'extract'): Promise<Result<ChainStepExecution>>
}

/**
 * Run a bounded sequence of instructions through an injected session runner.
 * `navigate <url>` steps route to navigate, `extract ...` steps run in extract
 * mode, and everything else runs in act mode. The first failed step or human
 * takeover ends the chain; earlier results are preserved in the trace.
 */
export async function executeChain(
  sessionId: string,
  steps: readonly ChainStep[],
  runner: ChainRunner,
): Promise<Result<ChainTrace>> {
  const list = steps.map((step) => step.instruction.trim()).filter((instruction) => instruction.length > 0)
  if (list.length === 0) {
    return err(domainError('INVALID_INPUT', 'A chain needs at least one non-empty step.', { details: { field: 'steps' } }))
  }
  if (list.length > MAX_CHAIN_STEPS) {
    return err(
      domainError('INVALID_INPUT', `A chain is capped at ${MAX_CHAIN_STEPS} steps (got ${list.length}).`, {
        details: { field: 'steps', count: list.length },
      }),
    )
  }
  const session = await runner.getSession(sessionId)
  if (!session.ok) return err(session.error)
  if (session.value.takeOverActive) {
    return err(
      domainError('TAKEOVER_LOCKED', 'Human takeover is active; chains cannot run in this session.', { details: { sessionId } }),
    )
  }

  const stepResults: ChainStepResult[] = []
  const pagesVisited: string[] = []
  let finalUrl = session.value.currentUrl
  let status: ChainTrace['status'] = 'completed'

  for (const [index, instruction] of list.entries()) {
    const navMatch = NAVIGATE_STEP.exec(instruction)
    const result = navMatch
      ? await runner.navigate(sessionId, navMatch[1])
      : await runner.act(sessionId, instruction, EXTRACT_STEP.test(instruction) ? 'extract' : 'act')

    if (!result.ok) {
      stepResults.push({
        index,
        instruction,
        ok: false,
        tier: null,
        message: result.error.message,
        url: finalUrl,
        title: null,
        textPreview: null,
        extractedJson: null,
        humanTakeoverRequired: false,
      })
      status = 'failed'
      break
    }

    const value = result.value
    const url = value.pageModel?.url ?? value.url ?? finalUrl
    stepResults.push({
      index,
      instruction,
      ok: true,
      tier: value.tier,
      message: value.message,
      url,
      title: value.title ?? value.pageModel?.title ?? null,
      textPreview: value.textPreview ?? value.pageModel?.textPreview ?? null,
      extractedJson: value.extractedJson,
      humanTakeoverRequired: value.humanTakeoverRequired,
    })
    finalUrl = url
    if (pagesVisited[pagesVisited.length - 1] !== url) pagesVisited.push(url)
    if (value.humanTakeoverRequired) {
      status = 'human_takeover'
      break
    }
  }

  return ok({ sessionId, status, stepResults, finalUrl, pagesVisited })
}

// ---------------------------------------------------------------------------
// Deterministic planner
// ---------------------------------------------------------------------------

/** One planned instruction with a short explanation. */
export interface PlannedStep {
  readonly instruction: string
  readonly note: string
}

/** A deterministic decomposition of a natural-language goal. */
export interface ChainPlan {
  readonly goal: string
  readonly interpretation: string
  readonly steps: readonly PlannedStep[]
}

/** Significant lower-case tokens used for catalog matching. */
export function goalTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .filter((token) => token.length >= 3)
}

/** Overlap score between a catalog entry and a token list. */
export function indexScore(entry: SitePageIndexEntry, tokens: readonly string[]): number {
  const haystack = [
    ...goalTokens(entry.title),
    ...entry.keywords.flatMap((keyword) => goalTokens(keyword)),
    ...goalTokens(entry.summary),
  ]
  const haystackSet = new Set(haystack)
  let score = 0
  for (const token of tokens) {
    if (haystackSet.has(token)) score += 1
    else if (haystack.some((candidate) => candidate.startsWith(token) || token.startsWith(candidate))) score += 0.5
  }
  return score
}

/** Rank catalog entries against tokens, breaking ties by registry order. */
export function rankIndex(
  index: readonly SitePageIndexEntry[],
  tokens: readonly string[],
): { entry: SitePageIndexEntry; score: number }[] {
  return index
    .map((entry, position) => ({ entry, score: indexScore(entry, tokens), position }))
    .filter((ranked) => ranked.score > 0)
    .sort((a, b) => b.score - a.score || a.position - b.position)
    .map((ranked) => ({ entry: ranked.entry, score: ranked.score }))
}

/** Pick the best entry whose page id, title, or keywords contain a required term. */
function pickEntry(
  index: readonly SitePageIndexEntry[],
  tokens: readonly string[],
  required: readonly string[],
): SitePageIndexEntry | null {
  const wanted = required.map((term) => term.toLowerCase())
  const candidates = index.filter((entry) => {
    const haystack = new Set([
      ...goalTokens(entry.pageId),
      ...goalTokens(entry.title),
      ...entry.keywords.flatMap((keyword) => goalTokens(keyword)),
    ])
    return wanted.some((term) =>
      [...haystack].some((candidate) => candidate === term || candidate.startsWith(term) || term.startsWith(candidate)),
    )
  })
  const ranked = rankIndex(candidates, tokens)
  if (ranked.length > 0) return ranked[0].entry
  return candidates[0] ?? null
}

function clauseAfter(goal: string, marker: RegExp): string | null {
  const match = marker.exec(goal)
  if (!match) return null
  const clause = goal.slice(match.index + match[0].length).replace(/[.!?]+$/, '').trim()
  return clause.length > 0 ? clause : null
}

function capped(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`
}

interface Decomposition {
  readonly interpretation: string
  readonly steps: PlannedStep[]
}

/** Decompose a goal into catalog URLs and semantic steps. */
function decompose(goal: string, index: readonly SitePageIndexEntry[]): Decomposition | null {
  const lowered = goal.toLowerCase()
  const tokens = goalTokens(goal)

  const ticketView = /\b(?:view|open|read|check|look at)\b[^.]*\bticket\s*#?(\d{4})\b/.exec(lowered)
  if (ticketView) {
    const entry = pickEntry(index, tokens, ['ticket'])
    if (entry) {
      return {
        interpretation: `open ticket ${ticketView[1]} via ${entry.pageId}`,
        steps: [
          { instruction: `navigate ${entry.url}`, note: `ticket page: ${entry.title}` },
          { instruction: 'extract the ticket detail and conversation thread', note: 'structured extraction' },
        ],
      }
    }
  }
  const messageView = /\b(?:view|open|read|check|look at)\b[^.]*\b(?:message|email|mail)\s*#?(\d{4})\b/.exec(lowered)
  if (messageView) {
    const entry = pickEntry(index, tokens, ['message', 'mail'])
    if (entry) {
      return {
        interpretation: `open message ${messageView[1]} via ${entry.pageId}`,
        steps: [
          { instruction: `navigate ${entry.url}`, note: `message page: ${entry.title}` },
          { instruction: 'extract the message body and attachments', note: 'structured extraction' },
        ],
      }
    }
  }

  if (/\b(?:compose|write|draft|send|reply)\b/.test(lowered) && /\b(?:e-?mail|message|mail)\b/.test(lowered)) {
    const entry = pickEntry(index, tokens, ['compose', 'email', 'mail'])
    if (entry) {
      const explicitAddress = /(?:to|for)\s+([\w.+-]+@[\w.-]+\.[a-z]{2,})/i.exec(goal)
      const to = explicitAddress ? explicitAddress[1] : 'recipient@example.com'
      const subject = clauseAfter(goal, /\b(?:about|regarding|re:)\s+/i) ?? 'Follow-up'
      const body = `Prepared from the supplied goal: "${capped(goal, 300)}".`
      return {
        interpretation: `compose an email to ${to} (sending stops for human confirmation)`,
        steps: [
          { instruction: `navigate ${entry.url}`, note: 'compose form' },
          { instruction: `fill To with ${to}`, note: 'recipient' },
          { instruction: `fill Subject with ${capped(subject, 80)}`, note: 'subject line' },
          { instruction: `fill Body with ${capped(body, 300)}`, note: 'message body' },
          { instruction: 'send email', note: 'consequential — the chain ends in human takeover' },
        ],
      }
    }
  }

  if (/\b(?:order|buy|purchase)\b/.test(lowered)) {
    const product = pickEntry(index, tokens, ['product', 'sku', 'catalog'])
    const catalog = pickEntry(index, tokens, ['catalog', 'shop', 'product'])
    if (product) {
      const qtyMatch = /(?:^|\s)(\d{1,2})(?=\s|x|×|$)/.exec(goal)
      const qty = qtyMatch ? Math.min(99, Math.max(1, Number.parseInt(qtyMatch[1], 10))) : 1
      const wantsCart = /\b(?:cart|basket)\b/.test(lowered)
      const steps: PlannedStep[] = [
        { instruction: `navigate ${product.url}`, note: `product page: ${product.title}` },
        { instruction: `fill Quantity with ${qty}`, note: 'quantity field' },
        { instruction: 'add to cart', note: 'add-to-cart form submit' },
      ]
      if (wantsCart) {
        const cart = pickEntry(index, tokens, ['cart'])
        if (cart) steps.push({ instruction: `navigate ${cart.url}`, note: 'show the cart' })
      }
      return { interpretation: `order ${qty} x ${product.title}${wantsCart ? ' and show the cart' : ''}`, steps }
    }
    if (catalog) {
      return {
        interpretation: 'order — no matching product page; browse the catalog',
        steps: [
          { instruction: `navigate ${catalog.url}`, note: 'browse the catalog' },
          { instruction: 'extract the product list', note: 'list available products' },
        ],
      }
    }
  }

  if (/\b(?:create|file|log|open|new)\b/.test(lowered) && /\bticket\b/.test(lowered)) {
    const entry = pickEntry(index, tokens, ['ticket', 'new', 'create'])
    if (entry) {
      const subject = clauseAfter(goal, /\b(?:about|for|saying)\s+/i) ?? 'Support request'
      const priorityMatch = /\b(urgent|high|normal|low)\b/.exec(lowered)
      const priority = priorityMatch ? priorityMatch[1] : 'normal'
      const description = `Reported through the chain planner. Original goal: "${capped(goal, 300)}".`
      return {
        interpretation: `create a ${priority}-priority ticket about "${capped(subject, 60)}"`,
        steps: [
          { instruction: `navigate ${entry.url}`, note: 'new-ticket form' },
          { instruction: `fill Subject with ${capped(subject, 80)}`, note: 'subject (required)' },
          { instruction: `set Priority to ${priority}`, note: 'priority select' },
          { instruction: `fill Description with ${capped(description, 300)}`, note: 'description (required)' },
          { instruction: 'create ticket', note: 'submit the ticket form' },
        ],
      }
    }
  }

  if (/\bcompar\w*\b/.test(lowered)) {
    const entry = pickEntry(index, tokens, ['compare', 'comparison', 'metric'])
    if (entry) {
      const subject = clauseAfter(goal, /\b(?:of|for|compare|comparison)\s+/i)
      const metric = subject ? capped(subject, 60) : 'Primary metric'
      const periodMatch = /\b(last 7 days|last 30 days|quarter to date|year to date)\b/.exec(lowered)
      const period = periodMatch ? periodMatch[1] : 'last 30 days'
      return {
        interpretation: `run a ${period} comparison of ${metric}`,
        steps: [
          { instruction: `navigate ${entry.url}`, note: 'comparison form' },
          { instruction: `set Metric to ${metric}`, note: 'metric select' },
          { instruction: `set Period to ${period}`, note: 'period select' },
          { instruction: 'run comparison', note: 'confirm outcome with the series' },
        ],
      }
    }
  }

  if (/\backnowledge\b/.test(lowered) && /\balert\b/.test(lowered)) {
    const entry = pickEntry(index, tokens, ['alert', 'acknowledge', 'severity'])
    if (entry) {
      const alertMatch = /\b(\d{3})\b/.exec(goal)
      return {
        interpretation: alertMatch ? `acknowledge alert ${alertMatch[1]}` : 'acknowledge the first alert',
        steps: [
          { instruction: `navigate ${entry.url}`, note: 'alert list' },
          { instruction: alertMatch ? `acknowledge alert ${alertMatch[1]}` : 'acknowledge the first alert', note: 'acknowledge button' },
        ],
      }
    }
  }

  if (/\b(?:search|find|look for)\b/.test(lowered) && /\b(?:products?|items?|catalog|shop|equipment)\b/.test(lowered)) {
    const entry = pickEntry(index, tokens, ['catalog', 'search', 'product'])
    if (entry) {
      const query = clauseAfter(goal, /\bfor\s+/i) ?? 'product'
      return {
        interpretation: `search the catalog for "${capped(query, 60)}"`,
        steps: [
          { instruction: `navigate ${entry.url}`, note: 'catalog search form' },
          { instruction: `fill Search with ${capped(query, 60)}`, note: 'search box (required)' },
          { instruction: 'search products', note: 'submit the search form' },
        ],
      }
    }
  }

  if (/\brunbook\b|\bclose\b|\bprocedure\b/.test(lowered)) {
    const entry = pickEntry(index, tokens, ['runbook', 'procedure', 'checklist'])
    if (entry) {
      return {
        interpretation: `open ${entry.title} and extract the procedure`,
        steps: [
          { instruction: `navigate ${entry.url}`, note: 'procedure page' },
          { instruction: 'extract the procedure and verification steps', note: 'structured extraction' },
        ],
      }
    }
  }

  if (/\bstatus\b|\buptime\b|\bincident\b|\boutage\b|\bdegraded\b/.test(lowered)) {
    const entry = pickEntry(index, tokens, ['status', 'uptime', 'incident'])
    if (entry) {
      return {
        interpretation: `check ${entry.title} and extract component health`,
        steps: [
          { instruction: `navigate ${entry.url}`, note: 'status board' },
          { instruction: 'extract the component status and incident history', note: 'structured extraction' },
        ],
      }
    }
  }

  if (/\b(?:research|investigate|brief|summar\w+|report on|find out|what is|how is|are there|how many)\b/.test(lowered)) {
    const ranked = rankIndex(index, tokens).slice(0, 3)
    if (ranked.length > 0) {
      return {
        interpretation: `gather information from ${ranked.length} relevant page(s): ${ranked.map((entry) => entry.entry.title).join('; ')}`,
        steps: ranked.flatMap((rankedEntry): PlannedStep[] => [
          { instruction: `navigate ${rankedEntry.entry.url}`, note: `source: ${rankedEntry.entry.title}` },
          { instruction: 'extract the page content', note: 'structured extraction for the brief' },
        ]),
      }
    }
  }

  if (/\b(?:show|open|view|check|read|go to|display|look at)\b/.test(lowered)) {
    const best = rankIndex(index, tokens)[0]
    if (best) {
      const wantsExtract = /\b(?:read|summar\w+|what|list|show me|extract)\b/.test(lowered)
      const steps: PlannedStep[] = [{ instruction: `navigate ${best.entry.url}`, note: `catalog match: ${best.entry.title}` }]
      if (wantsExtract) steps.push({ instruction: 'extract the page content', note: 'structured extraction' })
      return { interpretation: `open ${best.entry.title} (${best.entry.url})`, steps }
    }
  }

  return null
}

/** Deterministically decompose a goal using only the supplied page catalog. */
export function planChain(goalText: string, index: readonly SitePageIndexEntry[]): Result<ChainPlan> {
  const goal = goalText.trim()
  if (goal.length === 0) {
    return err(domainError('INVALID_INPUT', 'The chain goal must not be empty.', { details: { field: 'goal' } }))
  }
  const decomposition = decompose(goal, index)
  if (!decomposition) {
    return err(
      domainError(
        'PLAN_INVALID',
        `The chain planner could not decompose: "${capped(goal, 120)}". Known verbs: order <item>, create ticket, compose/send email, compare <metric>, acknowledge alert, search catalog, open runbook, check status, view <ticket|message|page>.`,
        { details: { goal: capped(goal, 200) } },
      ),
    )
  }
  if (decomposition.steps.length > MAX_CHAIN_STEPS) {
    return err(
      domainError('PLAN_INVALID', `The decomposed plan exceeds the ${MAX_CHAIN_STEPS}-step chain cap.`, {
        details: { steps: decomposition.steps.length },
      }),
    )
  }
  return ok({ goal, interpretation: decomposition.interpretation, steps: decomposition.steps })
}

/** A plan and the trace produced by executing it. */
export interface PlannedChainResult {
  readonly plan: ChainPlan
  readonly trace: ChainTrace
}

/** Plan a goal and immediately execute the resulting chain. */
export async function runPlannedChain(
  sessionId: string,
  goal: string,
  index: readonly SitePageIndexEntry[],
  runner: ChainRunner,
): Promise<Result<PlannedChainResult>> {
  const plan = await Promise.resolve(planChain(goal, index))
  if (!plan.ok) return err(plan.error)
  const trace = await executeChain(
    sessionId,
    plan.value.steps.map((step) => ({ instruction: step.instruction })),
    runner,
  )
  if (!trace.ok) return err(trace.error)
  return ok({ plan: plan.value, trace: trace.value })
}
