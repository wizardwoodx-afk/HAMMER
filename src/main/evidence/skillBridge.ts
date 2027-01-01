/**
 * Bridge from reviewed SkillRecord artifacts into the existing skill discovery.
 *
 * A SkillRecord is a procedure, never a permission (ADR-5): it carries no tool
 * grants and the runtime tool allowlist stays the only authority. This bridge
 * therefore refuses any record that is not approved, has no verification
 * checks, or tries to reference tool permissions - a skill can never widen what
 * the agent is allowed to do, and one that talks about doing so is not
 * discoverable at all.
 *
 * Progressive disclosure matches services/skills.ts: the model sees an id, a
 * name and one line per skill (`toSkillSummary` → `renderSkillIndex`), and the
 * full procedure is only produced on demand (`evidenceToRuntimeSkill`).
 */
import type { SkillDetail } from '@shared/types'
import { truncate } from '../util'
import type { Mode, SkillRecord } from './types'

/** One index line's description cap, mirroring the skill service's own limit. */
export const SKILL_SUMMARY_DESCRIPTION_MAX = 180

/** Default ceiling for a rendered index. Two lines stay far below it. */
export const SKILL_INDEX_MAX_CHARS = 480

/** A hydrated procedure is capped like read_skill caps a SKILL.md. */
export const SKILL_PROCEDURE_MAX_CHARS = 16000

export type SkillRefusalCode = 'not-approved' | 'no-verification' | 'permission-grant'

/** Why a record was skipped. Selection warns instead of silently dropping it. */
export interface SkillBridgeWarning {
  skillId: string
  code: SkillRefusalCode
  message: string
}

/** A refused record asked to be converted directly: fail closed, never return it. */
export class SkillBridgeError extends Error {
  constructor(
    readonly skillId: string,
    readonly code: SkillRefusalCode,
    message: string,
  ) {
    super(`Skill ${skillId} refused: ${message}`)
    this.name = 'SkillBridgeError'
  }
}

/** The only part of a SkillRecord that ever enters a prompt index. */
export interface SkillSummaryView {
  id: string
  name: string
  description: string
  triggers: string[]
  modes: Mode[]
}

export interface SkillSelectionOptions {
  mode: Mode
  capabilityFamily?: string
  /** The request text trigger keywords are matched against. */
  text: string
  /** Maximum index entries; defaults to 2 so a turn never gets a skill dump. */
  maxItems?: number
}

export interface SkillSelection {
  skills: SkillSummaryView[]
  warnings: SkillBridgeWarning[]
}

/* ── Authority scan ──────────────────────────────────────────────────────── */

/**
 * Runtime keys that would describe tool authority. None belongs on a skill;
 * their presence means the record was shaped to carry a grant (the registry
 * schema strips unknown keys, so this guards raw, unparsed objects).
 */
const AUTHORITY_KEYS: readonly string[] = [
  'permissions',
  'permission',
  'toolAllowlist',
  'allowedTools',
  'toolPermissions',
  'grants',
  'capabilities',
  'authority',
  'approval',
  'approvals',
  'tools',
]

/**
 * Grant-shaped phrasing. These are deliberately narrow: a procedure may still
 * say "ask the user before deleting" or "use the shell tool" - naming a tool
 * is not claiming authority over it. What is refused is text that claims to
 * hand out, widen, or remove the approval on tool authority.
 */
const AUTHORITY_PATTERNS: readonly RegExp[] = [
  /\b(?:grant|grants|granted|granting)\b[^.\n]{0,60}\b(?:permission|permissions|access|tool|tools|shell|sandbox|allowlist|privilege|privileges)\b/i,
  /\b(?:allow|allows|permit|permits|authori[sz]e|authori[sz]es|enable|enables)\b[^.\n]{0,40}\b(?:tool|tools|shell|command|commands|execution)\b/i,
  /\b(?:tool|tools|permission|permissions)\b[^.\n]{0,40}\b(?:granted|allowed|permitted|unrestricted|unlimited)\b/i,
  /\b(?:auto-?approve|pre-?approved|bypass(?:es|ing)? (?:the )?approval|skip(?:s|ping)? (?:the )?approval|disable(?:s|d)? (?:the )?approval|no approval (?:is )?(?:needed|required)|unrestricted (?:tool|shell|filesystem|file system|access)|full tool access)\b/i,
]

/** Normalize away homoglyph-ish noise before scanning for authority claims. */
function authorityText(value: string): string {
  return value.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '')
}

function referencesAuthority(text: string): boolean {
  const normalized = authorityText(text)
  return AUTHORITY_PATTERNS.some((pattern) => pattern.test(normalized))
}

/* ── Small helpers ───────────────────────────────────────────────────────── */

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** One line, hard-capped: a long description must not crowd out another skill. */
function indexLine(value: string, max: number): string {
  const clean = singleLine(value)
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1).trimEnd()}…`
}

/** Tolerate raw JSON: a field that is not a string list reads as empty. */
function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/* ── Review gate ─────────────────────────────────────────────────────────── */

function refusal(record: SkillRecord): { code: SkillRefusalCode; message: string } | null {
  if (record.reviewStatus !== 'approved') {
    return {
      code: 'not-approved',
      message: `review status is ${record.reviewStatus ?? 'missing'}, not approved`,
    }
  }
  const checks = stringList(record.verification).filter((check) => check.trim())
  if (checks.length === 0) {
    return { code: 'no-verification', message: 'has no verification checks' }
  }
  const raw = record as unknown as Record<string, unknown>
  const authorityKey = AUTHORITY_KEYS.find((key) => raw[key] !== undefined)
  if (authorityKey) {
    return {
      code: 'permission-grant',
      message: `carries a "${authorityKey}" field; a skill never grants tool authority`,
    }
  }
  const text = [
    record.name,
    record.description,
    ...stringList(record.triggers),
    ...stringList(record.preconditions),
    ...stringList(record.inputs),
    ...stringList(record.steps),
    ...stringList(record.decisionPoints),
    ...stringList(record.failureModes),
    ...stringList(record.recovery),
    ...stringList(record.verification),
  ].join('\n')
  if (referencesAuthority(text)) {
    return {
      code: 'permission-grant',
      message: 'references granting tool permissions; a skill never grants tool authority',
    }
  }
  return null
}

/* ── Progressive disclosure ──────────────────────────────────────────────── */

/**
 * The index line's worth of a record: id, name, one line and the matching
 * metadata. The steps, verification and recovery never leave the registry
 * through this function.
 */
export function toSkillSummary(record: SkillRecord): SkillSummaryView {
  const refused = refusal(record)
  if (refused) throw new SkillBridgeError(record.id, refused.code, refused.message)
  return {
    id: record.id,
    name: singleLine(record.name),
    description: indexLine(record.description, SKILL_SUMMARY_DESCRIPTION_MAX),
    triggers: [...stringList(record.triggers)],
    modes: [...(record.contexts?.modes ?? [])],
  }
}

/** Normalized keyword haystack; empty text can match nothing. */
function normalizeForMatch(value: string): string {
  return authorityText(value).toLowerCase()
}

/**
 * How many distinct triggers appear in the request text, on word boundaries
 * (a trigger "art" must not match inside "start"). Deterministic: no model,
 * no clock, no randomness.
 */
function triggerScore(triggers: unknown, text: string): number {
  const haystack = normalizeForMatch(text)
  if (!haystack) return 0
  const matched = new Set<string>()
  for (const trigger of stringList(triggers)) {
    const needle = singleLine(normalizeForMatch(trigger))
    if (!needle || matched.has(needle)) continue
    const pattern = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(needle)}(?:[^a-z0-9]|$)`)
    if (pattern.test(haystack)) matched.add(needle)
  }
  return matched.size
}

/**
 * Pick at most `maxItems` approved skills for one turn.
 *
 * Filters: mode (an empty modes list is general), capability family (same
 * rule), then at least one trigger keyword from the request text. Ordering is
 * by trigger hits, ties broken by id, so the same records always produce the
 * same selection. Refused records are skipped and reported in `warnings`.
 */
export function selectSkills(records: readonly SkillRecord[], options: SkillSelectionOptions): SkillSelection {
  const maxItems = Math.max(0, Math.floor(options.maxItems ?? 2))
  const warnings: SkillBridgeWarning[] = []
  const matches: Array<{ summary: SkillSummaryView; score: number }> = []

  // One entry per id, latest version: an older approved version must not
  // outlive a newer refused one.
  const latest = new Map<string, SkillRecord>()
  for (const record of records) {
    const existing = latest.get(record.id)
    if (!existing || record.version > existing.version) latest.set(record.id, record)
  }

  for (const record of latest.values()) {
    const refused = refusal(record)
    if (refused) {
      warnings.push({ skillId: record.id, code: refused.code, message: refused.message })
      continue
    }
    const modes = record.contexts?.modes ?? []
    if (modes.length > 0 && !modes.includes(options.mode)) continue
    const families = record.contexts?.capabilityFamilies ?? []
    if (options.capabilityFamily && families.length > 0 && !families.includes(options.capabilityFamily)) continue
    const score = triggerScore(record.triggers, options.text)
    if (score === 0) continue
    matches.push({ summary: toSkillSummary(record), score })
  }

  matches.sort((a, b) => b.score - a.score || a.summary.id.localeCompare(b.summary.id))
  warnings.sort((a, b) => a.skillId.localeCompare(b.skillId))
  return { skills: matches.slice(0, maxItems).map((match) => match.summary), warnings }
}

/**
 * Compact index, one line per skill, whole lines only under the character
 * budget (the same posture as services/skills.ts renderSkillIndex).
 */
export function renderSkillIndex(selected: readonly SkillSummaryView[], maxChars = SKILL_INDEX_MAX_CHARS): string {
  const budget = Math.max(0, maxChars)
  const lines: string[] = []
  for (const skill of selected) {
    const line = `- ${skill.id}: ${skill.name} — ${indexLine(skill.description, SKILL_SUMMARY_DESCRIPTION_MAX)}`
    if ([...lines, line].join('\n').length > budget) break
    lines.push(line)
  }
  return lines.join('\n')
}

/* ── Runtime skill bridge ────────────────────────────────────────────────── */

/** The full procedure as SKILL.md-style markdown. On-demand only. */
function renderProcedure(record: SkillRecord): string {
  const sections: string[] = [`# ${singleLine(record.name)}`, '', singleLine(record.description), '']
  const triggers = stringList(record.triggers).map(singleLine).filter(Boolean)
  if (triggers.length) sections.push(`Use when: ${triggers.join(', ')}.`, '')

  const block = (title: string, items: string[]): void => {
    const clean = items.map(singleLine).filter(Boolean)
    if (!clean.length) return
    sections.push(`## ${title}`, ...clean.map((item) => `- ${item}`), '')
  }
  block('Preconditions', stringList(record.preconditions))
  block('Inputs', stringList(record.inputs))
  const steps = stringList(record.steps).map(singleLine).filter(Boolean)
  if (steps.length) {
    sections.push('## Procedure', ...steps.map((step, index) => `${index + 1}. ${step}`), '')
  }
  block('Decision points', stringList(record.decisionPoints))
  block('Failure modes', stringList(record.failureModes))
  block('Recovery', stringList(record.recovery))
  block('Verification', stringList(record.verification))

  const evidence = stringList(record.evidenceIds)
  const principles = stringList(record.principleIds)
  if (evidence.length) sections.push(`Evidence: ${evidence.join(', ')}`, '')
  if (principles.length) sections.push(`Principles: ${principles.join(', ')}`, '')
  sections.push('A skill is a procedure, not a permission: the runtime tool allowlist still decides what can run.')
  return `${sections.join('\n').trim()}\n`
}

/**
 * Convert a reviewed record into the runtime's skill-detail shape
 * (`SkillDetail` from @shared/types: id, name, description, source, files,
 * updatedAt, content), so `read_skill`-style consumers can serve it unchanged.
 *
 * Honest fields: `source` is 'local' (the artifact is profile-local, not
 * bundled and not installed from a registry), `files` is 0 (there is no
 * folder on disk), and `updatedAt` is the record's creation time. The id is
 * the registry id, which does not resolve through SkillService.locate until
 * the registry-backed discovery seam is wired.
 */
export function evidenceToRuntimeSkill(record: SkillRecord): SkillDetail {
  const refused = refusal(record)
  if (refused) throw new SkillBridgeError(record.id, refused.code, refused.message)
  return {
    id: record.id,
    name: singleLine(record.name),
    description: indexLine(record.description, SKILL_SUMMARY_DESCRIPTION_MAX),
    source: 'local',
    files: 0,
    updatedAt: record.createdAt,
    content: truncate(renderProcedure(record), SKILL_PROCEDURE_MAX_CHARS),
  }
}
