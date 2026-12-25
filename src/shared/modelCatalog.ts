/**
 * SelfImpulse Proprietary Model Profiles & Capability Catalog.
 *
 * Defines thinking support, effort tiers, visibility, and context-window
 * budgets for local and hosted models without third-party branding.
 */

/**
 * The six reasoning-effort rungs every effort surface offers, in display
 * order. `default` means "the model's own balance" and is the absence of an
 * override, not a seventh level of work.
 */
export const THINKING_EFFORT_LEVELS = [
  'default',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const

export type ThinkingEffortLevel = (typeof THINKING_EFFORT_LEVELS)[number]

/**
 * The stored vocabulary: exactly the rungs. Kept as a named alias so persisted
 * profiles and older readers keep one type to import.
 */
export type ThinkingEffort = ThinkingEffortLevel

/**
 * Old persisted spellings that predate the six-rung vocabulary, each mapped to
 * the nearest rung that still means the same thing. Anything not listed here
 * and not a rung reads as Default, so no stored profile ever breaks.
 */
const LEGACY_EFFORT_ALIASES: Readonly<Record<string, ThinkingEffortLevel>> = {
  minimal: 'low',
  mid: 'medium',
  'extra-high': 'xhigh',
  extrahigh: 'xhigh',
  'x-high': 'xhigh',
  extra: 'xhigh',
  maximum: 'max',
  ultra: 'max',
}

/**
 * Collapse any stored effort onto one of the six rungs. Values written by
 * older builds never break: known legacy spellings map to their nearest rung
 * and anything unrecognized reads as the model's own default.
 */
export function normalizeThinkingEffort(
  effort: ThinkingEffort | string | null | undefined
): ThinkingEffortLevel {
  if (typeof effort !== 'string') return 'default'
  const value = effort.trim().toLowerCase()
  if ((THINKING_EFFORT_LEVELS as readonly string[]).includes(value)) {
    return value as ThinkingEffortLevel
  }
  return LEGACY_EFFORT_ALIASES[value] ?? 'default'
}

export interface ModelProfile {
  id: string
  label: string
  thinkingSupported: boolean
  thinkingEnabled: boolean
  thinkingEffort: ThinkingEffort
  visible: boolean
  contextWindowTokens: number
  isCustom?: boolean
}

export const CONTEXT_WINDOW_STEPS = [200_000, 400_000, 1_000_000] as const

export const DEFAULT_MODEL_PROFILES: ModelProfile[] = [
  {
    id: 'si-auto',
    label: 'Auto',
    thinkingSupported: false,
    thinkingEnabled: false,
    /* answers directly; the old persisted middle rung meant Default */
    thinkingEffort: 'default',
    visible: true,
    contextWindowTokens: 200_000
  },
  {
    id: 'si-deep',
    label: 'Deep',
    thinkingSupported: true,
    thinkingEnabled: true,
    thinkingEffort: 'high',
    visible: true,
    contextWindowTokens: 200_000
  },
  {
    id: 'si-fast',
    label: 'Fast',
    thinkingSupported: false,
    thinkingEnabled: false,
    thinkingEffort: 'low',
    visible: true,
    contextWindowTokens: 200_000
  },
  {
    id: 'si-efficient',
    label: 'Efficient',
    thinkingSupported: false,
    thinkingEnabled: false,
    thinkingEffort: 'low',
    visible: true,
    contextWindowTokens: 200_000
  },
  {
    id: 'si-extended',
    label: 'Extended',
    thinkingSupported: true,
    thinkingEnabled: true,
    thinkingEffort: 'high',
    visible: true,
    contextWindowTokens: 1_000_000
  }
]

export function contextWindowRatio(tokens: number): number {
  const clamped = Math.max(50_000, Math.min(1_000_000, tokens))
  return Math.round((clamped / 1_000_000) * 100)
}

export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return '1M'
  return `${Math.round(tokens / 1000)}K`
}
