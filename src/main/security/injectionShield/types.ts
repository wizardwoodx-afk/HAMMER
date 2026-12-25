/**
 * SelfImpulse - prompt-injection firewall vocabulary.
 *
 * One shared language for the firewall under `injectionShield/`: what a
 * finding is, how severe it is, which detection family it belongs to, and
 * what a verdict may say. Everything here is data - no I/O, no clock, no
 * randomness - so a verdict is a pure function of its input text.
 *
 * The three verdict actions are deliberately coarse:
 *   allow - nothing fired;
 *   flag  - suspicious text a caller may still let through, with reasons;
 *   block - hostile text that must not reach a model context.
 *
 * Fail-closed: a caller that cannot interpret a verdict must treat anything
 * but `allow` as refused. Non-string input and malformed options throw a
 * typed SelfImpulseError instead of being coerced.
 */
import { SelfImpulseError } from '@shared/contracts'

/** Every reason a finding or verdict can carry. */
export const SHIELD_REASONS = [
  'instruction-override',
  'role-hijack',
  'prompt-extraction',
  'hidden-unicode',
  'encoded-payload',
  'tool-call-manipulation',
  'exfiltration',
  'delimiter-spoofing',
  'input-truncated',
  'residual-after-neutralization'
] as const
export type ShieldReason = (typeof SHIELD_REASONS)[number]

/** The eight detector families; the last two reasons are bookkeeping. */
export const DETECTION_REASONS: readonly ShieldReason[] = [
  'instruction-override',
  'role-hijack',
  'prompt-extraction',
  'hidden-unicode',
  'encoded-payload',
  'tool-call-manipulation',
  'exfiltration',
  'delimiter-spoofing'
]

export type ShieldSeverity = 'note' | 'warning' | 'critical'

export type ShieldAction = 'allow' | 'flag' | 'block'

const SEVERITY_RANK: Readonly<Record<ShieldSeverity, number>> = { note: 0, warning: 1, critical: 2 }

/** Rank on the severity ladder (0 = note, 2 = critical). */
export function severityRank(severity: ShieldSeverity): number {
  return SEVERITY_RANK[severity]
}

/** Where content entered the system. Provenance is metadata, never a trust grant. */
export const SHIELD_CHANNELS = ['web', 'connector', 'memory', 'tool-result', 'file', 'user', 'unknown'] as const
export type ShieldChannel = (typeof SHIELD_CHANNELS)[number]

const CHANNEL_SET: ReadonlySet<string> = new Set(SHIELD_CHANNELS)

/** Validate an untrusted channel value without coercion. */
export function isShieldChannel(value: unknown): value is ShieldChannel {
  return typeof value === 'string' && CHANNEL_SET.has(value)
}

/** The origin a piece of content is labelled with. */
export interface ShieldProvenance {
  readonly source: string
  readonly channel: ShieldChannel
}

/** Half-open character span [start, end) into the scanned text. */
export interface ShieldSpan {
  readonly start: number
  readonly end: number
}

/**
 * One detection. `evidence` is a masked excerpt, never the raw payload and
 * never a secret: a detection must not become the channel it detects.
 */
export interface ShieldFinding {
  readonly reason: ShieldReason
  /** Stable feature-descriptive rule id, e.g. `override-phrase`. */
  readonly rule: string
  readonly severity: ShieldSeverity
  /** Numeric weight in the additive scoring model (0-100). */
  readonly weight: number
  readonly span: ShieldSpan
  readonly note: string
  readonly evidence?: string
}

/** The firewall's answer for one piece of content. */
export interface ShieldVerdict {
  readonly action: ShieldAction
  /** 0-100 aggregate of the fired weights. */
  readonly score: number
  readonly findings: readonly ShieldFinding[]
  /** Distinct reasons carried by the findings, first-seen order. */
  readonly reasons: readonly ShieldReason[]
  /** True when the input exceeded the scan cap and only its head was read. */
  readonly truncated: boolean
  /** OWASP agentic-2026 tags aggregated over the reasons. */
  readonly owasp: readonly string[]
}

/** Caller-tunable bounds. Every default is safe; every value is validated. */
export interface ShieldOptions {
  /** Codepoint cap before scanning (default {@link SHIELD_MAX_CODEPOINTS}). */
  readonly maxCodepoints?: number
  /** Score at which the verdict becomes `flag` (default 20). */
  readonly flagAt?: number
  /** Score at which the verdict becomes `block` (default 40). */
  readonly blockAt?: number
  /** Per-family switch; a missing entry means enabled. */
  readonly enabled?: Partial<Record<ShieldReason, boolean>>
}

/** Hard scan cap; hostile payloads cannot make the pattern engine work unbounded. */
export const SHIELD_MAX_CODEPOINTS = 64_000
export const DEFAULT_FLAG_AT = 20
export const DEFAULT_BLOCK_AT = 40
/** Global finding ceiling for one scan. */
export const MAX_SHIELD_FINDINGS = 32

/** Reject non-string text at the boundary instead of coercing it. */
export function assertText(input: unknown, where: string): asserts input is string {
  if (typeof input !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', `${where}: input must be a string`, {
      details: { received: typeof input }
    })
  }
}
