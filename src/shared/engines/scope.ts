/**
 * Per-group engine scope: which settings groups belong to one space, which
 * are one value for both, and which may never cross the data boundary.
 *
 * A group is one settings surface (brain & models, voice, connections,
 * approvals...). The operator assigns each group a scope:
 *
 *   'personal'  the group is configured in Home
 *   'work'      the group is configured in Work
 *   'shared'    one value for both engines
 *
 * `'personal'` and `'work'` name where a group lives; they never copy one
 * engine's value into the other. Only `'shared'` makes one value
 * authoritative for both, which is why it is the only choice that needs a
 * confirmation and the only one a never-share group refuses.
 *
 * The data boundary is never shareable: workspace roots, memory stores,
 * credentials and activity logs stay inside the space that owns them, and
 * asking to share one throws {@link NeverShareScopeError}.
 *
 * This module is pure: no storage, no Electron, no UI. The main-process
 * resolver (`src/main/engines/scopeResolver.ts`) persists the choices; the
 * settings surface renders them.
 */
import type { EngineId } from './schema'

/* ── Vocabulary ─────────────────────────────────────────────────────────── */

/** The three places a settings group can live. */
export type ScopeChoice = 'personal' | 'work' | 'shared'

/** Every choice, in the order a selector offers them. */
export const SCOPE_CHOICES: readonly ScopeChoice[] = ['personal', 'work', 'shared']

/**
 * What a group is allowed to become by default.
 *
 * - `shared`      one value is the intended default (appearance, language)
 * - `separate`    each space configures its own value
 * - `never_share` per-space always; sharing is refused by the resolver
 */
export type ScopeDefault = 'shared' | 'separate' | 'never_share'

/** The stable ids of the settings groups. Storage and logic use these only. */
export type ScopeGroupId =
  | 'identity'
  | 'brain'
  | 'personality'
  | 'chatColor'
  | 'voice'
  | 'connections'
  | 'limits'
  | 'privacy'
  | 'approvals'
  | 'skills'
  | 'triggers'
  | 'browser'
  | 'logging'
  | 'memory'
  | 'workspace'
  | 'credentials'
  | 'general'

export interface ScopeGroup {
  id: ScopeGroupId
  /** What a person sees. */
  label: string
  /** One line: what the group carries. */
  description: string
  defaultScope: ScopeDefault
  /** Why the group can never be shared; only on never-share groups. */
  lockedReason?: string
  /** Shown whenever the group is shared; only where sharing is risky. */
  shareWarning?: string
}

/* ── The groups ─────────────────────────────────────────────────────────── */

const NEVER_WORKSPACE =
  'Folder grants belong to one space. Another engine never reads them, so there is nothing to share.'
const NEVER_MEMORY =
  'Memory is a per-coworker store. One engine never reads another engine’s memory.'
const NEVER_CREDENTIALS =
  'Secrets live in one engine’s keychain namespace. They are never copied to the other engine.'
const NEVER_LOGGING =
  'The activity log records what happened inside one space. Moving it would move the history it records.'
const SHARE_APPROVALS =
  'Sharing approvals gives both engines the same permission rules. Read the rule before you apply it.'

/**
 * Every settings group, in display order, with its default scope.
 *
 * Defaults follow the owner’s rule: harmless presentation and model settings
 * are shared; policy, identity and integrations are separate; anything that
 * is a data store or a secret is never shareable.
 */
export const SCOPE_GROUPS: readonly ScopeGroup[] = [
  {
    id: 'identity',
    label: 'Identity',
    description: 'Name, role and the one-line purpose a coworker introduces itself with.',
    defaultScope: 'separate'
  },
  {
    id: 'brain',
    label: 'Brain & models',
    description: 'The model choice and reasoning settings a coworker runs on.',
    defaultScope: 'shared'
  },
  {
    id: 'personality',
    label: 'Personality',
    description: 'Tone and response style.',
    defaultScope: 'shared'
  },
  {
    id: 'chatColor',
    label: 'Chat color',
    description: 'The color a conversation takes.',
    defaultScope: 'shared'
  },
  {
    id: 'voice',
    label: 'Voice',
    description: 'Spoken replies and the voice choice.',
    defaultScope: 'separate'
  },
  {
    id: 'connections',
    label: 'Connections',
    description: 'Linked accounts and external services.',
    defaultScope: 'separate'
  },
  {
    id: 'limits',
    label: 'Limits',
    description: 'Step, time and spend ceilings.',
    defaultScope: 'separate'
  },
  {
    id: 'privacy',
    label: 'Privacy',
    description: 'What may leave this device.',
    defaultScope: 'separate'
  },
  {
    id: 'approvals',
    label: 'Approvals & permissions',
    description: 'What runs on its own and what waits for a person.',
    defaultScope: 'separate',
    shareWarning: SHARE_APPROVALS
  },
  {
    id: 'skills',
    label: 'Skills',
    description: 'Installed skills and what they may do.',
    defaultScope: 'separate'
  },
  {
    id: 'triggers',
    label: 'Triggers',
    description: 'Scheduled and event-driven runs.',
    defaultScope: 'separate'
  },
  {
    id: 'browser',
    label: 'Browser',
    description: 'Browser preferences and saved browsing data.',
    defaultScope: 'separate'
  },
  {
    id: 'logging',
    label: 'Logging & activity',
    description: 'Run logs and the activity record.',
    defaultScope: 'never_share',
    lockedReason: NEVER_LOGGING
  },
  {
    id: 'memory',
    label: 'Memory',
    description: 'What a coworker remembers between sessions.',
    defaultScope: 'never_share',
    lockedReason: NEVER_MEMORY
  },
  {
    id: 'workspace',
    label: 'Workspace',
    description: 'Folders a coworker may read and write.',
    defaultScope: 'never_share',
    lockedReason: NEVER_WORKSPACE
  },
  {
    id: 'credentials',
    label: 'Credentials',
    description: 'Keys and secrets held for this space.',
    defaultScope: 'never_share',
    lockedReason: NEVER_CREDENTIALS
  },
  {
    id: 'general',
    label: 'General',
    description: 'Language, startup behavior and everyday preferences.',
    defaultScope: 'shared'
  }
]

const GROUP_BY_ID = new Map<ScopeGroupId, ScopeGroup>(SCOPE_GROUPS.map((group) => [group.id, group]))

/** Every group id, in display order. */
export const SCOPE_GROUP_IDS: readonly ScopeGroupId[] = SCOPE_GROUPS.map((group) => group.id)

/** True when a value is one of the known group ids (tolerant readers use it). */
export function isScopeGroupId(value: unknown): value is ScopeGroupId {
  return typeof value === 'string' && GROUP_BY_ID.has(value as ScopeGroupId)
}

/** True when a value is one of the three scope choices. */
export function isScopeChoice(value: unknown): value is ScopeChoice {
  return value === 'personal' || value === 'work' || value === 'shared'
}

/** One group by id. An unknown id is a programming error, never a silent default. */
export function scopeGroup(id: ScopeGroupId): ScopeGroup {
  const group = GROUP_BY_ID.get(id)
  if (!group) throw new Error(`Unknown settings scope group "${String(id)}".`)
  return group
}

/* ── Pure helpers ───────────────────────────────────────────────────────── */

/** The group’s default scope: shared, separate, or never shareable. */
export function scopeFor(group: ScopeGroupId): ScopeDefault {
  return scopeGroup(group).defaultScope
}

/** Whether the operator may ever choose "Same for both" for this group. */
export function canShare(group: ScopeGroupId): boolean {
  return scopeFor(group) !== 'never_share'
}

/** The choice a group starts with before anyone edits it. */
export function defaultScopeChoice(group: ScopeGroupId): ScopeChoice {
  return scopeFor(group) === 'shared' ? 'shared' : 'personal'
}

/**
 * The choice a stored value really means: invalid or forbidden values fall
 * back to the default. A never-share group can never read back as shared,
 * even from a tampered record.
 */
export function effectiveScope(group: ScopeGroupId, stored?: ScopeChoice): ScopeChoice {
  if (!isScopeChoice(stored)) return defaultScopeChoice(group)
  if (stored === 'shared' && !canShare(group)) return defaultScopeChoice(group)
  return stored
}

/* ── Typed refusal ──────────────────────────────────────────────────────── */

/** Thrown whenever code asks to share a group tied to the data boundary. */
export class NeverShareScopeError extends Error {
  readonly code = 'never_share_scope'
  readonly group: ScopeGroupId

  constructor(group: ScopeGroupId) {
    super(`"${scopeGroup(group).label}" is tied to one space’s data boundary and can never be shared.`)
    this.name = 'NeverShareScopeError'
    this.group = group
  }
}

/* ── Resolution ─────────────────────────────────────────────────────────── */

/** What one engine’s settings are, plus the shared value when there is one. */
export interface ScopedValues<T> {
  /** The stored choice; omitted means the group’s default. */
  scope?: ScopeChoice
  /** The one value both engines read when the group is shared. */
  shared?: T
  /** Each engine’s own value. */
  personal: T
  work: T
}

/**
 * The value an engine should use for one group.
 *
 * Shared groups resolve to the shared value when one has been saved, and to
 * the engine’s own value until then. Personal/work groups always resolve to
 * the asking engine’s own value: the choice names where the group lives, it
 * never copies one engine’s setting into the other.
 *
 * A never-share group resolves per engine and throws if the caller offers a
 * shared value at all.
 */
export function resolveScoped<T>(
  group: ScopeGroupId,
  engineId: EngineId,
  values: ScopedValues<T>
): T {
  const own = engineId === 'work' ? values.work : values.personal
  if (!canShare(group)) {
    if (values.scope === 'shared' || values.shared !== undefined) {
      throw new NeverShareScopeError(group)
    }
    return own
  }
  const scope = effectiveScope(group, values.scope)
  if (scope === 'shared' && values.shared !== undefined) return values.shared
  return own
}
