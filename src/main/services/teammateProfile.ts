/**
 * Teammate — a persistent AI teammate profile with durable memory.
 *
 * A teammate is a durable coworker with a name, one job, standing
 * instructions, and memory that persists across conversations: preferences,
 * standing rules, facts about the person and their work, and a dated log
 * of completed work. Memory can be inspected, corrected, and forgotten
 * through chat-like operations (remember / recall / correct / forget).
 *
 * Some facts are shared across every teammate — things true about the
 * person regardless of which teammate is talking (their name, their
 * timezone). A shared fact has `teammateId: null`; a teammate's own facts
 * carry that teammate's id. `recall` always returns a teammate's own facts
 * plus the shared ones, so any teammate sees the whole picture.
 *
 * Storage is a single JSON file:
 *
 *   <root>/teammates/teammates.json
 *   { version: 1, teammates: [...], facts: [...] }
 *
 * written atomically (see ../atomic). The file is loaded lazily on first
 * use; every operation on an instance is serialized through one queue, and
 * a mutation is only swapped into the in-memory cache after its write
 * succeeds, so a failed write never leaves memory claiming state the disk
 * does not hold. A stored file that cannot be read or parsed is refused
 * with a typed error and left byte-for-byte unchanged — never silently
 * deleted or overwritten.
 *
 * Exactly one teammate may be primary at a time. Creating a teammate with
 * `isPrimary: true`, or calling `setPrimary`, demotes the previous
 * primary. A teammate created without `isPrimary` is never primary, so
 * `primary()` can legitimately return null when teammates exist but none
 * was chosen as primary. Deleting a teammate removes its profile and its
 * own facts; shared facts belong to the person, not to that teammate, and
 * remain.
 *
 * Lifecycle: a directly created teammate starts `ready` (the historical
 * behaviour); `proposeTeammate` starts `proposed`, and only
 * `approveProposal` (→ `preparing`) then `markReady` (→ `ready`) makes it
 * able to act. `pauseTeammate` / `resumeTeammate` move between `ready`
 * (or `preparing`) and `paused`; `terminateTeammate` and a rejected
 * proposal are terminal. Transitions are validated against
 * TEAMMATE_LIFECYCLE_TRANSITIONS and illegal ones throw
 * TeammateLifecycleError. Only a `ready` teammate may be primary, and
 * `canAct` is true only for `ready`.
 *
 * Organisation: `reportsTo` names a manager teammate (or null). Self-
 * reports, unknown managers, and reporting cycles are refused.
 *
 * Revisions: every profile/configuration mutation appends an immutable
 * TeammateRevision holding the author, timestamp, changed-field summary,
 * and the full prior configuration. `restoreRevision` copies a prior
 * configuration back as a brand-new revision — history is never rewritten,
 * lifecycle status is never rewound by a restore, and a terminal
 * teammate's configuration is frozen.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId, nowIso } from '../util'
import { EngineApprovalsSchema, resolveEngine } from '@shared/engines'
import type { EngineApprovals, EngineId } from '@shared/engines'
import {
  TEAMMATE_AVATAR_FACE,
  TEAMMATE_AVATAR_GLYPHS,
  defaultTeammateAvatar
} from '@shared/types'
import type { TeammateAvatarGlyph, TeammateModelChoice } from '@shared/types'
/* The one immutability guard (typed engine/immutable error), shared with the
 * settings patch path - never a second local copy of the rule. */
import { assertEngineUnchanged } from '../engines/policy'

export type TeammateLifecycleStatus =
  | 'proposed'
  | 'preparing'
  | 'ready'
  | 'paused'
  | 'terminated'
  | 'rejected'

export interface TeammateProfile {
  id: string
  name: string
  job: string
  /** One-line description of what this coworker is for. */
  description: string
  instructions: string
  isPrimary: boolean
  /**
   * The Engine this coworker runs on, chosen at creation and immutable.
   * Records written before engines existed are `personal` (the old chat
   * mode); the migration maps the old modes onto it. Every update path
   * refuses a change here (see replaceTeammate), so this is the one field
   * no mutation can rewrite.
   */
  engineId: EngineId
  /**
   * The model assignment, ids only (credentials never live here). Null
   * until one is chosen; records written before this field existed load
   * with null.
   */
  model: TeammateModelChoice | null
  /**
   * The coworker avatar's colour, degrees on the colour wheel (0-359).
   * Records written before avatars were choosable load a deterministic
   * default seeded from the id (see defaultTeammateAvatar).
   */
  avatarHue: number
  /** The coworker avatar's face/shape, from the bounded shared vocabulary. */
  avatarGlyph: TeammateAvatarGlyph
  /** The whole face when one was chosen; absent on older records. */
  avatarFace?: string
  /**
   * Tool ids this coworker may use, recorded from its Engine at creation.
   * Absent on records written before the bridge carried a belt - that
   * means "everything the Engine allows" (see engines/effective-tools).
   */
  enabledTools?: string[]
  /**
   * The Engine's approval posture, recorded at creation so a coworker
   * keeps the rules it was hired under. Records written before this field
   * existed resolve to their Engine's current posture on load.
   */
  approvals: EngineApprovals
  /** Lifecycle state; only `ready` teammates can act or be primary. */
  status: TeammateLifecycleStatus
  /** The manager teammate's id, or null when this teammate has no manager. */
  reportsTo: string | null
  /** Who proposed this teammate, or null for a directly created one. */
  proposedBy: string | null
  /** Who approved/rejected the proposal, when a proposal was decided. */
  proposalDecidedBy: string | null
  createdAt: string
  updatedAt: string
}

/**
 * One immutable configuration revision for a teammate. `priorConfig` is
 * the full configuration before the recorded mutation (for the creation
 * revision, seq 1, it is the initial configuration — there was no prior).
 * `changedFields` summarises what that mutation changed (`updatedAt` is
 * never listed); mutations that change no configuration field record an
 * empty list rather than being dropped.
 */
export interface TeammateRevision {
  id: string
  teammateId: string
  seq: number
  createdAt: string
  author: string
  changedFields: string[]
  note: string
  priorConfig: TeammateProfile
}

/** Own-fact counts for one teammate, derived from stored facts only. */
export interface TeammateWorkloadCounts {
  teammateId: string
  totalFacts: number
  byKind: Record<FactKind, number>
  latestWorklogAt: string | null
}

export type FactKind = 'preference' | 'rule' | 'fact' | 'worklog'

export interface TeammateFact {
  id: string
  /** The owning teammate's id, or null for a fact shared by all teammates. */
  teammateId: string | null
  kind: FactKind
  text: string
  source: 'chat' | 'routine' | 'system'
  createdAt: string
  updatedAt: string
}

export class TeammateError extends Error {
  override readonly name: string = 'TeammateError'
}

/** An illegal lifecycle transition, or a mutation of a terminal teammate. */
export class TeammateLifecycleError extends TeammateError {
  override readonly name: string = 'TeammateLifecycleError'
}

/**
 * Legal lifecycle moves. `terminated` and `rejected` are terminal.
 * Approving a proposal lands in `preparing`; `markReady` completes it.
 */
export const TEAMMATE_LIFECYCLE_TRANSITIONS: Readonly<
  Record<TeammateLifecycleStatus, readonly TeammateLifecycleStatus[]>
> = {
  proposed: ['preparing', 'rejected', 'terminated'],
  preparing: ['ready', 'paused', 'terminated'],
  ready: ['paused', 'terminated'],
  paused: ['ready', 'terminated'],
  terminated: [],
  rejected: []
}

export function teammateCanTransition(
  from: TeammateLifecycleStatus,
  to: TeammateLifecycleStatus
): boolean {
  return (TEAMMATE_LIFECYCLE_TRANSITIONS[from] ?? []).includes(to)
}

/** Delegation readiness for a profile already in hand. */
export function isTeammateReadyToAct(
  profile: Pick<TeammateProfile, 'status'> | null | undefined
): boolean {
  return profile?.status === 'ready'
}

/**
 * The Engine guard an update patch passes before any mutation runs: a
 * coworker's Engine is fixed at creation, so a patch that carries one is
 * refused with the typed EngineImmutableError even below the strict IPC
 * schema that already rejects it. An absent (or identical) engine is not a
 * change and passes.
 */
export function assertTeammatePatchEngineUnchanged(
  profile: Pick<TeammateProfile, 'engineId'>,
  patch: { engineId?: unknown }
): void {
  assertEngineUnchanged(profile.engineId, patch.engineId)
}

/* ── Storage shape ───────────────────────────────────────────────────────── */

interface TeammateState {
  teammates: TeammateProfile[]
  facts: TeammateFact[]
  revisions: TeammateRevision[]
}

interface TeammateFile {
  version: 1
  teammates: TeammateProfile[]
  facts: TeammateFact[]
  revisions: TeammateRevision[]
}

const LIFECYCLE_STATUSES: readonly TeammateLifecycleStatus[] = [
  'proposed',
  'preparing',
  'ready',
  'paused',
  'terminated',
  'rejected'
]

const TERMINAL_STATUSES: readonly TeammateLifecycleStatus[] = ['terminated', 'rejected']

/** Profile fields a configuration revision diffs (id/engine/dates never change). */
const CONFIG_FIELDS = [
  'name',
  'job',
  'description',
  'instructions',
  'isPrimary',
  'status',
  'reportsTo',
  'proposedBy',
  'proposalDecidedBy',
  'model',
  'avatarHue',
  'avatarGlyph',
  'avatarFace',
  'enabledTools',
  'approvals'
] as const

const FACT_KINDS: readonly FactKind[] = ['preference', 'rule', 'fact', 'worklog']
const FACT_SOURCES: readonly TeammateFact['source'][] = ['chat', 'routine', 'system']

/** Digest group titles, in display order. Worklog entries render last. */
const KIND_SECTIONS: readonly { kind: FactKind; title: string }[] = [
  { kind: 'rule', title: 'Rules' },
  { kind: 'preference', title: 'Preferences' },
  { kind: 'fact', title: 'Facts' },
  { kind: 'worklog', title: 'Recent work' }
]

/** Only the most recent worklog entries appear in a memory digest. */
const RECENT_WORK_LIMIT = 10

/** Trailing marker on a prompt context cut down to its character bound. */
const PROMPT_CONTEXT_TRUNCATION_MARKER = '\n… [truncated]'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFactKind(value: unknown): value is FactKind {
  return typeof value === 'string' && (FACT_KINDS as readonly string[]).includes(value)
}

function isFactSource(value: unknown): value is TeammateFact['source'] {
  return typeof value === 'string' && (FACT_SOURCES as readonly string[]).includes(value)
}

function isLifecycleStatus(value: unknown): value is TeammateLifecycleStatus {
  return typeof value === 'string' && (LIFECYCLE_STATUSES as readonly string[]).includes(value)
}

function corruptError(detail: string): TeammateError {
  return new TeammateError(
    `Teammate memory cannot be opened: the stored file is corrupt or unreadable (${detail}). ` +
      'It was left unchanged — nothing was deleted or overwritten.'
  )
}

/** A stored model assignment: ids only, bounded like the IPC contract. */
function parseModelChoice(value: unknown): TeammateModelChoice | null {
  if (value === undefined || value === null) return null
  if (
    !isRecord(value) ||
    typeof value.providerId !== 'string' ||
    typeof value.modelId !== 'string' ||
    !value.providerId ||
    value.providerId.length > 64 ||
    !value.modelId ||
    value.modelId.length > 128
  ) {
    throw corruptError('a teammate has an invalid model assignment')
  }
  return { providerId: value.providerId, modelId: value.modelId }
}

/** A stored tool list; absent is meaningful (everything the Engine allows). */
function parseEnabledTools(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value) || value.some((tool) => typeof tool !== 'string' || !tool)) {
    throw corruptError('a teammate has an invalid tool list')
  }
  return [...(value as string[])]
}

/** One bounded avatar choice: a whole-degree hue and a known face/shape. */
function isAvatarGlyph(value: unknown): value is TeammateAvatarGlyph {
  return typeof value === 'string' && (TEAMMATE_AVATAR_GLYPHS as readonly string[]).includes(value)
}

function assertAvatarFace(value: unknown): string {
  if (typeof value !== 'string' || !TEAMMATE_AVATAR_FACE.test(value)) {
    throw new TeammateError('Unknown avatar face.')
  }
  return value
}

function assertAvatarHue(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 359) {
    throw new TeammateError('An avatar hue must be a whole number of degrees from 0 to 359.')
  }
  return value
}

/**
 * A stored avatar. Absent fields are migration-tolerant (the id-seeded
 * default), but a field that is present and off-shape is corrupt - the same
 * rule the rest of the record follows, never a silent coercion.
 */
function parseAvatar(
  entry: Record<string, unknown>,
  id: string
): { avatarHue: number; avatarGlyph: TeammateAvatarGlyph; avatarFace?: string } {
  const fallback = defaultTeammateAvatar(id)
  if (entry.avatarFace !== undefined && (typeof entry.avatarFace !== 'string' || !TEAMMATE_AVATAR_FACE.test(entry.avatarFace))) {
    throw corruptError('a teammate has an unknown avatar face')
  }
  const face = entry.avatarFace === undefined ? {} : { avatarFace: entry.avatarFace }
  if (entry.avatarHue === undefined && entry.avatarGlyph === undefined) {
    return { avatarHue: fallback.hue, avatarGlyph: fallback.glyph, ...face }
  }
  const avatarHue = entry.avatarHue === undefined ? fallback.hue : entry.avatarHue
  const avatarGlyph = entry.avatarGlyph === undefined ? fallback.glyph : entry.avatarGlyph
  if (
    typeof avatarHue !== 'number' ||
    !Number.isInteger(avatarHue) ||
    avatarHue < 0 ||
    avatarHue > 359
  ) {
    throw corruptError('a teammate has an invalid avatar hue')
  }
  if (!isAvatarGlyph(avatarGlyph)) {
    throw corruptError('a teammate has an unknown avatar face')
  }
  return { avatarHue, avatarGlyph, ...face }
}

/**
 * Parse one stored profile. Lifecycle/reporting fields are optional for
 * backward compatibility: a pre-lifecycle file's teammates were usable, so
 * a missing status defaults to `ready` and a missing manager to null.
 * A field that is present but off-shape is corrupt, never coerced.
 */
function parseProfileEntry(entry: unknown): TeammateProfile {
  if (
    !isRecord(entry) ||
    typeof entry.id !== 'string' ||
    typeof entry.name !== 'string' ||
    typeof entry.job !== 'string' ||
    typeof entry.instructions !== 'string' ||
    typeof entry.isPrimary !== 'boolean' ||
    typeof entry.createdAt !== 'string' ||
    typeof entry.updatedAt !== 'string'
  ) {
    throw corruptError('a teammate is missing required fields')
  }
  if (entry.status !== undefined && !isLifecycleStatus(entry.status)) {
    throw corruptError('a teammate has an unknown lifecycle status')
  }
  if (
    entry.reportsTo !== undefined &&
    !(typeof entry.reportsTo === 'string' || entry.reportsTo === null)
  ) {
    throw corruptError('a teammate has an invalid reporting link')
  }
  if (
    entry.proposedBy !== undefined &&
    !(typeof entry.proposedBy === 'string' || entry.proposedBy === null)
  ) {
    throw corruptError('a teammate has an invalid proposer')
  }
  if (
    entry.proposalDecidedBy !== undefined &&
    !(typeof entry.proposalDecidedBy === 'string' || entry.proposalDecidedBy === null)
  ) {
    throw corruptError('a teammate has an invalid proposal decider')
  }
  /* A pre-engine record has no engine field: it came from the old chat
   * default, so it is `personal`. A present but unknown value is corrupt
   * (never coerced): guessing would silently move a coworker's data boundary. */
  if (entry.engineId !== undefined && entry.engineId !== 'personal' && entry.engineId !== 'work') {
    throw corruptError('a teammate has an unknown engine')
  }
  const engineId = (entry.engineId ?? 'personal') as EngineId
  if (entry.description !== undefined && typeof entry.description !== 'string') {
    throw corruptError('a teammate has an invalid description')
  }
  /* A record written before the bridge carried an approval posture loads
   * with its Engine's current one: it was hired under that Engine, and no
   * posture was ever recorded that could be preferred over it. */
  let approvals: EngineApprovals
  if (entry.approvals === undefined) {
    approvals = resolveEngine(engineId).approvals
  } else {
    const parsed = EngineApprovalsSchema.safeParse(entry.approvals)
    if (!parsed.success) throw corruptError('a teammate has an invalid approval posture')
    approvals = parsed.data
  }
  return {
    id: entry.id,
    name: entry.name,
    job: entry.job,
    description: entry.description ?? '',
    instructions: entry.instructions,
    isPrimary: entry.isPrimary,
    engineId,
    model: parseModelChoice(entry.model),
    ...parseAvatar(entry, entry.id),
    enabledTools: parseEnabledTools(entry.enabledTools),
    approvals,
    status: entry.status ?? 'ready',
    reportsTo: entry.reportsTo ?? null,
    proposedBy: entry.proposedBy ?? null,
    proposalDecidedBy: entry.proposalDecidedBy ?? null,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt
  }
}

/**
 * Parse and shape-check the stored file. Anything off-shape is reported as
 * corrupt (cannot be opened) rather than silently dropped to an empty book:
 * forgetting is an explicit operation, never a side effect of a bad read.
 */
function parseTeammateFile(raw: string): TeammateState {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw corruptError('not valid JSON')
  }
  if (!isRecord(parsed) || parsed.version !== 1) {
    throw corruptError('unexpected format or version')
  }
  if (!Array.isArray(parsed.teammates) || !Array.isArray(parsed.facts)) {
    throw corruptError('missing teammates or facts list')
  }

  const teammates: TeammateProfile[] = (parsed.teammates as unknown[]).map(parseProfileEntry)

  const facts: TeammateFact[] = []
  for (const entry of parsed.facts as unknown[]) {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      !(typeof entry.teammateId === 'string' || entry.teammateId === null) ||
      !isFactKind(entry.kind) ||
      typeof entry.text !== 'string' ||
      !isFactSource(entry.source) ||
      typeof entry.createdAt !== 'string' ||
      typeof entry.updatedAt !== 'string'
    ) {
      throw corruptError('a fact is missing required fields')
    }
    facts.push({
      id: entry.id,
      teammateId: entry.teammateId,
      kind: entry.kind,
      text: entry.text,
      source: entry.source,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt
    })
  }

  // Revisions are optional in the file (pre-revision stores have none);
  // when present every entry must be fully formed. A snapshot's own
  // reporting link is NOT checked against current teammates: it is a
  // historical record and its manager may since have been deleted.
  if (parsed.revisions !== undefined && !Array.isArray(parsed.revisions)) {
    throw corruptError('revisions are not a list')
  }
  const revisions: TeammateRevision[] = []
  for (const entry of (parsed.revisions as unknown[] | undefined) ?? []) {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      typeof entry.teammateId !== 'string' ||
      typeof entry.seq !== 'number' ||
      !Number.isInteger(entry.seq) ||
      entry.seq < 1 ||
      typeof entry.createdAt !== 'string' ||
      typeof entry.author !== 'string' ||
      !entry.author.trim() ||
      !Array.isArray(entry.changedFields) ||
      entry.changedFields.some((field) => typeof field !== 'string') ||
      (entry.note !== undefined && typeof entry.note !== 'string')
    ) {
      throw corruptError('a revision is missing required fields')
    }
    revisions.push({
      id: entry.id,
      teammateId: entry.teammateId,
      seq: entry.seq,
      createdAt: entry.createdAt,
      author: entry.author,
      changedFields: [...(entry.changedFields as string[])],
      note: entry.note ?? '',
      priorConfig: parseProfileEntry(entry.priorConfig)
    })
  }

  // Semantic shape, not just field types: duplicate ids, two primaries, or
  // a fact owned by a teammate that does not exist are all states this
  // service can never write, so a file claiming them is corrupt. Accepting
  // them silently made primary() pick an arbitrary winner and hid orphan
  // facts from every recall.
  const teammateIds = new Set<string>()
  let primaryCount = 0
  for (const teammate of teammates) {
    if (teammateIds.has(teammate.id)) throw corruptError('duplicate teammate id')
    teammateIds.add(teammate.id)
    if (teammate.isPrimary) primaryCount += 1
  }
  if (primaryCount > 1) throw corruptError('more than one primary teammate')
  // A terminal teammate is never primary (termination demotes), a manager
  // link must point at a real teammate other than itself, and no chain of
  // managers may cycle back to its starting teammate.
  const byId = new Map(teammates.map((teammate) => [teammate.id, teammate]))
  for (const teammate of teammates) {
    if (teammate.isPrimary && TERMINAL_STATUSES.includes(teammate.status)) {
      throw corruptError('a terminated or rejected teammate is primary')
    }
    if (teammate.reportsTo !== null) {
      if (teammate.reportsTo === teammate.id) {
        throw corruptError('a teammate reports to itself')
      }
      if (!byId.has(teammate.reportsTo)) {
        throw corruptError('a teammate reports to an unknown teammate')
      }
    }
    const visited = new Set<string>([teammate.id])
    let cursor = teammate.reportsTo
    while (cursor !== null) {
      if (visited.has(cursor)) throw corruptError('teammate reporting chain contains a cycle')
      visited.add(cursor)
      cursor = byId.get(cursor)?.reportsTo ?? null
    }
  }
  const factIds = new Set<string>()
  for (const fact of facts) {
    if (factIds.has(fact.id)) throw corruptError('duplicate fact id')
    factIds.add(fact.id)
    if (fact.teammateId !== null && !teammateIds.has(fact.teammateId)) {
      throw corruptError('a fact belongs to an unknown teammate')
    }
  }
  const revisionIds = new Set<string>()
  const revisionSeqs = new Set<string>()
  for (const revision of revisions) {
    if (revisionIds.has(revision.id)) throw corruptError('duplicate revision id')
    revisionIds.add(revision.id)
    if (!teammateIds.has(revision.teammateId)) {
      throw corruptError('a revision belongs to an unknown teammate')
    }
    if (revision.priorConfig.id !== revision.teammateId) {
      throw corruptError('a revision snapshot belongs to a different teammate')
    }
    const seqKey = `${revision.teammateId} ${revision.seq}`
    if (revisionSeqs.has(seqKey)) throw corruptError('duplicate revision sequence')
    revisionSeqs.add(seqKey)
  }

  revisions.sort(
    (a, b) =>
      a.teammateId < b.teammateId ? -1 : a.teammateId > b.teammateId ? 1 : a.seq - b.seq
  )
  return { teammates, facts, revisions }
}

/* ── Small shared helpers ────────────────────────────────────────────────── */

function requireNonEmpty(value: unknown, message: string): string {
  const text = String(value ?? '').trim()
  if (!text) throw new TeammateError(message)
  return text
}

/**
 * Validate and copy a model assignment (ids only). Undefined/null clears it;
 * an id that is empty or beyond the IPC bounds is refused, never truncated.
 */
function normalizeModelChoice(
  value: TeammateModelChoice | null | undefined
): TeammateModelChoice | null {
  if (value === undefined || value === null) return null
  if (!isRecord(value) || typeof value.providerId !== 'string' || typeof value.modelId !== 'string') {
    throw new TeammateError('A model assignment needs a provider id and a model id.')
  }
  const providerId = value.providerId.trim()
  const modelId = value.modelId.trim()
  if (!providerId || providerId.length > 64 || !modelId || modelId.length > 128) {
    throw new TeammateError(
      'A model assignment needs a provider id (1-64 characters) and a model id (1-128 characters).'
    )
  }
  return { providerId, modelId }
}

/** A requested Engine, or the default. Unknown ids are refused, never guessed. */
function parseEngineId(value: unknown): EngineId {
  if (value === undefined || value === null) return 'personal'
  if (value === 'personal' || value === 'work') return value
  throw new TeammateError(`Unknown Engine "${String(value)}": expected "personal" or "work".`)
}

function cloneProfile(profile: TeammateProfile): TeammateProfile {
  /* Nested values are copied too: a shallow spread would let a caller who
   * tampers with a returned revision rewrite the stored history behind it. */
  return {
    ...profile,
    model: profile.model ? { ...profile.model } : null,
    enabledTools: profile.enabledTools ? [...profile.enabledTools] : undefined,
    approvals: { ...profile.approvals }
  }
}

function cloneFact(fact: TeammateFact): TeammateFact {
  return { ...fact }
}

function cloneRevision(revision: TeammateRevision): TeammateRevision {
  return {
    ...revision,
    changedFields: [...revision.changedFields],
    priorConfig: cloneProfile(revision.priorConfig)
  }
}

/** Revision author for mutations whose caller gave no identity. */
function revisionAuthor(author: unknown): string {
  const text = String(author ?? '').trim()
  return text || 'system'
}

/** Configuration fields that differ between two profiles, in fixed order. */
function changedConfigFields(prior: TeammateProfile, next: TeammateProfile): string[] {
  return CONFIG_FIELDS.filter((field) => prior[field] !== next[field])
}

/**
 * Append the immutable revision recording `prior -> next` for one
 * teammate. The next sequence is per-teammate and monotonic; existing
 * revisions are never edited or removed by this helper.
 */
function appendRevision(
  revisions: TeammateRevision[],
  prior: TeammateProfile,
  next: TeammateProfile,
  author: string,
  at: string,
  note = '',
  changedOverride?: string[]
): TeammateRevision[] {
  const seq =
    revisions
      .filter((revision) => revision.teammateId === prior.id)
      .reduce((max, revision) => Math.max(max, revision.seq), 0) + 1
  const revision: TeammateRevision = {
    id: newId('revision'),
    teammateId: prior.id,
    seq,
    createdAt: at,
    author: revisionAuthor(author),
    changedFields: changedOverride ? [...changedOverride] : changedConfigFields(prior, next),
    note,
    priorConfig: cloneProfile(prior)
  }
  return [...revisions, revision]
}

/**
 * Validate a proposed manager link against a teammate list: the manager
 * must exist, must not be the teammate itself, and walking up from the
 * manager must never come back to the teammate (a cycle).
 */
function requireReportsTarget(
  teammates: TeammateProfile[],
  teammateId: string,
  reportsTo: string | null
): void {
  if (reportsTo === null) return
  if (reportsTo === teammateId) {
    throw new TeammateError('A teammate cannot report to itself.')
  }
  const byId = new Map(teammates.map((teammate) => [teammate.id, teammate]))
  if (!byId.has(reportsTo)) {
    throw new TeammateError(`No Teammate with id "${reportsTo}" exists to be the manager.`)
  }
  const visited = new Set<string>([teammateId])
  let cursor: string | null = reportsTo
  while (cursor !== null) {
    if (visited.has(cursor)) {
      throw new TeammateError(
        'That manager would create a reporting cycle — a teammate cannot report, directly or indirectly, to itself.'
      )
    }
    visited.add(cursor)
    cursor = byId.get(cursor)?.reportsTo ?? null
  }
}

function assertLifecycleTransition(
  current: TeammateProfile,
  to: TeammateLifecycleStatus,
  verb: string
): void {
  if (!teammateCanTransition(current.status, to)) {
    throw new TeammateLifecycleError(
      `Cannot ${verb} a teammate in state "${current.status}". ` +
        `Legal moves from "${current.status}": ${
          (TEAMMATE_LIFECYCLE_TRANSITIONS[current.status] ?? []).join(', ') || 'none'
        }.`
    )
  }
}

/** Oldest first. ISO timestamps sort lexicographically; ties keep stored order. */
function chronological(facts: TeammateFact[]): TeammateFact[] {
  return [...facts].sort((a, b) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0
  )
}

function newFact(
  teammateId: string | null,
  kind: FactKind,
  text: string,
  source: TeammateFact['source']
): TeammateFact {
  const now = nowIso()
  return { id: newId('fact'), teammateId, kind, text, source, createdAt: now, updatedAt: now }
}

/** Collapse embedded newlines so a multi-line fact stays one digest bullet. */
function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ')
}

function appendDigestSection(lines: string[], title: string, facts: TeammateFact[]): void {
  lines.push(`### ${title}`, '')
  const groups: string[] = []
  for (const section of KIND_SECTIONS) {
    let items = chronological(facts.filter((fact) => fact.kind === section.kind))
    if (section.kind === 'worklog') items = items.slice(-RECENT_WORK_LIMIT)
    if (!items.length) continue
    groups.push(`#### ${section.title}`)
    for (const fact of items) {
      groups.push(
        section.kind === 'worklog'
          ? `- ${fact.createdAt.slice(0, 10)}: ${oneLine(fact.text)}`
          : `- ${oneLine(fact.text)}`
      )
    }
    groups.push('')
  }
  if (!groups.length) {
    lines.push('- Nothing remembered yet.', '')
    return
  }
  lines.push(...groups)
}

/**
 * The human-readable "what do you remember" rendering: facts grouped by
 * kind (Rules / Preferences / Facts / Recent work, worklog capped at the
 * most recent entries), with the teammate's own memory and the shared
 * memory as separately labelled sections.
 */
function buildDigest(ownFacts: TeammateFact[], sharedFacts: TeammateFact[]): string {
  const lines: string[] = ['What I remember', '']
  appendDigestSection(lines, "This teammate's own memory", ownFacts)
  appendDigestSection(lines, 'Shared memory', sharedFacts)
  return lines.join('\n').trimEnd()
}

/**
 * The compact prompt rendering for the primary teammate: name and job,
 * standing instructions, then rules / preferences / facts (the primary's
 * own plus the shared ones, each group on one line). Worklog entries are
 * excluded — they are a dated log, not standing context. The result is
 * bounded to `maxChars`; an over-long rendering is cut and ends with the
 * truncation marker instead.
 */
function buildPromptContext(primary: TeammateProfile, facts: TeammateFact[], maxChars: number): string {
  const lines: string[] = [`[Teammate: ${oneLine(primary.name)} — ${oneLine(primary.job)}]`]
  if (primary.instructions.trim()) {
    lines.push(`Instructions: ${oneLine(primary.instructions)}`)
  }
  for (const section of KIND_SECTIONS) {
    if (section.kind === 'worklog') continue
    const items = chronological(facts.filter((fact) => fact.kind === section.kind))
    if (!items.length) continue
    lines.push(`${section.title}: ${items.map((fact) => oneLine(fact.text)).join('; ')}`)
  }
  const text = lines.join('\n')
  const limit = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 1500
  if (text.length <= limit) return text
  if (limit <= PROMPT_CONTEXT_TRUNCATION_MARKER.length) {
    return PROMPT_CONTEXT_TRUNCATION_MARKER.slice(0, limit)
  }
  return `${text.slice(0, limit - PROMPT_CONTEXT_TRUNCATION_MARKER.length).trimEnd()}${PROMPT_CONTEXT_TRUNCATION_MARKER}`
}

/* ── The service ─────────────────────────────────────────────────────────── */

export class TeammateService {
  private readonly rootDir?: string
  private state: TeammateState = { teammates: [], facts: [], revisions: [] }
  private loaded = false
  private loadPromise: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  /**
   * @param opts.rootDir Data root for tests (the analogue of
   *   `getPaths().root`); teammates live at
   *   `<rootDir>/teammates/teammates.json`. Omit in production to resolve
   *   through getPaths() lazily, on first use.
   */
  constructor(opts?: { rootDir?: string }) {
    this.rootDir = opts?.rootDir ? opts.rootDir : undefined
  }

  private filePath(): string {
    const root = this.rootDir ?? getPaths().root
    return join(root, 'teammates', 'teammates.json')
  }

  /**
   * Serialize every operation on this instance through one chain, so
   * concurrent read-modify-write sequences cannot interleave and lose an
   * update. The chain tail never keeps a rejection alive.
   */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(operation, operation)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    if (this.loadPromise === null) {
      this.loadPromise = this.load()
        .then(() => {
          this.loaded = true
        })
        .finally(() => {
          this.loadPromise = null
        })
    }
    await this.loadPromise
  }

  private async load(): Promise<void> {
    let raw: string
    try {
      raw = await fs.readFile(this.filePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.state = { teammates: [], facts: [], revisions: [] }
        return
      }
      throw corruptError('the stored file cannot be read')
    }
    this.state = parseTeammateFile(raw)
  }

  private async persist(state: TeammateState): Promise<void> {
    const file: TeammateFile = {
      version: 1,
      teammates: state.teammates,
      facts: state.facts,
      revisions: state.revisions
    }
    await atomicWriteFile(this.filePath(), JSON.stringify(file, null, 2), { mode: 0o600 })
  }

  /**
   * Commit a mutation: persist first, swap the cache only on success, so a
   * failed write never leaves memory claiming state disk does not hold.
   */
  private async commit(next: TeammateState): Promise<void> {
    await this.persist(next)
    this.state = next
  }

  private requireTeammate(state: TeammateState, id: string): TeammateProfile {
    const teammate = state.teammates.find((entry) => entry.id === id)
    if (!teammate) {
      throw new TeammateError(`No Teammate with id "${String(id ?? '')}" exists.`)
    }
    return teammate
  }

  private requirePrimary(state: TeammateState): TeammateProfile {
    const primary = state.teammates.find((entry) => entry.isPrimary)
    if (!primary) {
      throw new TeammateError(
        'No primary Teammate exists, so a fact without a teammateId cannot be assigned. ' +
          'Create a Teammate as primary, or name the teammate the fact belongs to.'
      )
    }
    return primary
  }

  /**
   * Replace one teammate profile (already loaded, inside the queue),
   * appending the immutable revision for the change. A terminal
   * (`terminated`/`rejected`) teammate's configuration is frozen: this
   * throws TeammateLifecycleError before `mutate` runs, so lifecycle
   * methods originating from a terminal state fail there too.
   */
  private async replaceTeammate(
    id: string,
    mutate: (current: TeammateProfile) => TeammateProfile,
    author?: string,
    note = ''
  ): Promise<TeammateProfile> {
    await this.ensureLoaded()
    const current = this.requireTeammate(this.state, id)
    if (TERMINAL_STATUSES.includes(current.status)) {
      throw new TeammateLifecycleError(
        `This teammate is "${current.status}" and its configuration can no longer be changed.`
      )
    }
    const mutated = mutate(current)
    // Identity, birth date and the Engine are not configuration a mutation may
    // rewrite. A callback that returns a different engineId is refused with
    // the typed error rather than silently pinned: switching engines would
    // cross the data boundary, and the product answer is a new coworker with
    // a copy of the chosen items.
    assertEngineUnchanged(current.engineId, mutated.engineId)
    const updated: TeammateProfile = {
      ...mutated,
      id: current.id,
      engineId: current.engineId,
      createdAt: current.createdAt
    }
    const teammates = this.state.teammates.map((entry) =>
      entry.id === id ? updated : entry
    )
    const revisions = appendRevision(
      this.state.revisions,
      current,
      updated,
      revisionAuthor(author),
      updated.updatedAt,
      note
    )
    await this.commit({ teammates, facts: this.state.facts, revisions })
    return cloneProfile(updated)
  }

  /** Shared creation path for `create` (ready) and `proposeTeammate`. */
  private async createLocked(input: {
    name: string
    job: string
    description?: string
    instructions: string
    isPrimary: boolean
    status: TeammateLifecycleStatus
    reportsTo: string | null
    proposedBy: string | null
    engineId: EngineId
    model?: TeammateModelChoice
    avatarHue?: number
    avatarGlyph?: TeammateAvatarGlyph
    avatarFace?: string
    enabledTools?: string[]
    approvals?: EngineApprovals
    author: string
  }): Promise<TeammateProfile> {
    await this.ensureLoaded()
    const id = newId('teammate')
    requireReportsTarget(this.state.teammates, id, input.reportsTo)
    const now = nowIso()
    const seededAvatar = defaultTeammateAvatar(id)
    if (input.avatarGlyph !== undefined && !isAvatarGlyph(input.avatarGlyph)) {
      throw new TeammateError('Unknown avatar face: expected one of the shared avatar options.')
    }
    const profile: TeammateProfile = {
      id,
      name: input.name,
      job: input.job,
      description: String(input.description ?? '').trim(),
      instructions: input.instructions,
      isPrimary: input.isPrimary,
      engineId: input.engineId,
      model: normalizeModelChoice(input.model),
      avatarHue:
        input.avatarHue === undefined ? seededAvatar.hue : assertAvatarHue(input.avatarHue),
      avatarGlyph: input.avatarGlyph ?? seededAvatar.glyph,
      ...(input.avatarFace === undefined ? {} : { avatarFace: assertAvatarFace(input.avatarFace) }),
      enabledTools:
        input.enabledTools === undefined ? undefined : [...input.enabledTools],
      approvals: input.approvals ?? resolveEngine(input.engineId).approvals,
      status: input.status,
      reportsTo: input.reportsTo,
      proposedBy: input.proposedBy,
      proposalDecidedBy: null,
      createdAt: now,
      updatedAt: now
    }
    let revisions = this.state.revisions
    const teammates = this.state.teammates.map((entry) => {
      if (!input.isPrimary || !entry.isPrimary) return entry
      const demoted: TeammateProfile = { ...entry, isPrimary: false, updatedAt: now }
      revisions = appendRevision(revisions, entry, demoted, input.author, now)
      return demoted
    })
    // Creation revision (seq 1): no prior configuration existed, so its
    // snapshot is the initial configuration and the summary is `created`.
    revisions = appendRevision(revisions, profile, profile, input.author, now, '', ['created'])
    await this.commit({ teammates: [...teammates, profile], facts: this.state.facts, revisions })
    return cloneProfile(profile)
  }

  /**
   * Create a teammate, ready to act. When `isPrimary` is true the previous
   * primary is demoted (with its own revision); otherwise the new teammate
   * is not primary (even when it is the first one), so `primary()` stays
   * null until a primary is chosen.
   */
  async create(input: {
    name: string
    job: string
    description?: string
    instructions?: string
    isPrimary?: boolean
    reportsTo?: string | null
    /** The Engine this coworker runs on. Defaults to `personal`. */
    engineId?: EngineId
    /** The model assignment (ids only), if one was chosen. */
    model?: TeammateModelChoice
    /** The avatar's colour in degrees; seeded from the new id when omitted. */
    avatarHue?: number
    /** The avatar's face/shape; seeded from the new id when omitted. */
    avatarGlyph?: TeammateAvatarGlyph
    avatarFace?: string
    /** Tool ids recorded from the Engine; omitted means everything it allows. */
    enabledTools?: string[]
    /** The Engine's approval posture; defaults to the resolved Engine's. */
    approvals?: EngineApprovals
    author?: string
  }): Promise<TeammateProfile> {
    const name = requireNonEmpty(input?.name, 'A Teammate needs a name.')
    const job = requireNonEmpty(input?.job, 'A Teammate needs a job.')
    const instructions = String(input?.instructions ?? '').trim()
    const reportsTo = input?.reportsTo ?? null
    const engineId = parseEngineId(input?.engineId)
    const author = revisionAuthor(input?.author)
    return this.enqueue(() =>
      this.createLocked({
        name,
        job,
        description: input?.description,
        instructions,
        isPrimary: input?.isPrimary === true,
        status: 'ready',
        reportsTo,
        proposedBy: null,
        engineId,
        model: input?.model,
        avatarHue: input?.avatarHue,
        avatarGlyph: input?.avatarGlyph,
        avatarFace: input?.avatarFace,
        enabledTools: input?.enabledTools,
        approvals: input?.approvals,
        author
      })
    )
  }

  /**
   * Propose a new teammate. It starts `proposed` — unable to act and never
   * primary — until a human approves it (`approveProposal` →
   * `preparing`, then `markReady` → `ready`) or rejects it (terminal).
   */
  async proposeTeammate(input: {
    name: string
    job: string
    instructions?: string
    reportsTo?: string | null
    proposedBy?: string
    /** The Engine the proposed coworker will run on (defaults to personal). */
    engineId?: EngineId
    /** Tool ids recorded from the Engine; omitted means everything it allows. */
    enabledTools?: string[]
  }): Promise<TeammateProfile> {
    const name = requireNonEmpty(input?.name, 'A proposed Teammate needs a name.')
    const job = requireNonEmpty(input?.job, 'A proposed Teammate needs a job.')
    const instructions = String(input?.instructions ?? '').trim()
    const reportsTo = input?.reportsTo ?? null
    const proposedBy = revisionAuthor(input?.proposedBy)
    return this.enqueue(() =>
      this.createLocked({
        name,
        job,
        instructions,
        isPrimary: false,
        status: 'proposed',
        reportsTo,
        proposedBy,
        engineId: parseEngineId(input?.engineId),
        ...(input?.enabledTools !== undefined ? { enabledTools: [...input.enabledTools] } : {}),
        author: proposedBy
      })
    )
  }

  async get(id: string): Promise<TeammateProfile | null> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const teammate = this.state.teammates.find((entry) => entry.id === id)
      return teammate ? cloneProfile(teammate) : null
    })
  }

  async primary(): Promise<TeammateProfile | null> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const teammate = this.state.teammates.find((entry) => entry.isPrimary)
      return teammate ? cloneProfile(teammate) : null
    })
  }

  async list(): Promise<TeammateProfile[]> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      return this.state.teammates.map(cloneProfile)
    })
  }

  /**
   * Make one teammate the primary, demoting whichever was primary before
   * (the demotion is revisioned too). Only a `ready` teammate may be
   * primary — a proposed, preparing, paused, or terminal one is refused.
   */
  async setPrimary(id: string, author?: string): Promise<TeammateProfile> {
    const revAuthor = revisionAuthor(author)
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const target = this.requireTeammate(this.state, id)
      if (target.status !== 'ready') {
        throw new TeammateLifecycleError(
          `Only a teammate in state "ready" can be primary; this one is "${target.status}".`
        )
      }
      const now = nowIso()
      let revisions = this.state.revisions
      const teammates = this.state.teammates.map((entry) => {
        if (entry.id === id) {
          const promoted: TeammateProfile = { ...entry, isPrimary: true, updatedAt: now }
          revisions = appendRevision(revisions, entry, promoted, revAuthor, now)
          return promoted
        }
        if (entry.isPrimary) {
          const demoted: TeammateProfile = { ...entry, isPrimary: false, updatedAt: now }
          revisions = appendRevision(revisions, entry, demoted, revAuthor, now)
          return demoted
        }
        return entry
      })
      await this.commit({ teammates, facts: this.state.facts, revisions })
      const updated = teammates.find((entry) => entry.id === id)!
      return cloneProfile(updated)
    })
  }

  async rename(id: string, name: string, author?: string): Promise<TeammateProfile> {
    const trimmed = requireNonEmpty(name, 'A Teammate name cannot be empty.')
    return this.enqueue(() =>
      this.replaceTeammate(
        id,
        (current) => ({ ...current, name: trimmed, updatedAt: nowIso() }),
        author
      )
    )
  }

  async setJob(id: string, job: string, author?: string): Promise<TeammateProfile> {
    const trimmed = requireNonEmpty(job, 'A Teammate job cannot be empty.')
    return this.enqueue(() =>
      this.replaceTeammate(
        id,
        (current) => ({ ...current, job: trimmed, updatedAt: nowIso() }),
        author
      )
    )
  }

  /** Replace the standing instructions. Empty instructions clear them. */
  async updateInstructions(
    id: string,
    instructions: string,
    author?: string
  ): Promise<TeammateProfile> {
    const trimmed = String(instructions ?? '').trim()
    return this.enqueue(() =>
      this.replaceTeammate(
        id,
        (current) => ({ ...current, instructions: trimmed, updatedAt: nowIso() }),
        author
      )
    )
  }

  /** Replace the description. An empty description clears it. */
  async setDescription(id: string, description: string, author?: string): Promise<TeammateProfile> {
    const trimmed = String(description ?? '').trim()
    return this.enqueue(() =>
      this.replaceTeammate(
        id,
        (current) => ({ ...current, description: trimmed, updatedAt: nowIso() }),
        author
      )
    )
  }

  /** Replace the model assignment (provider/model ids only; null clears it). */
  async setModel(
    id: string,
    model: TeammateModelChoice | null,
    author?: string
  ): Promise<TeammateProfile> {
    const normalized = normalizeModelChoice(model)
    return this.enqueue(() =>
      this.replaceTeammate(
        id,
        (current) => ({ ...current, model: normalized, updatedAt: nowIso() }),
        author
      )
    )
  }

  /**
   * Replace the avatar choices. Each field is optional and keeps its stored
   * value when omitted; the hue must be a whole degree 0-359 and the glyph one
   * of the shared face/shape options.
   */
  async setAvatar(
    id: string,
    avatar: { hue?: number; glyph?: TeammateAvatarGlyph; face?: string },
    author?: string
  ): Promise<TeammateProfile> {
    if (avatar.hue !== undefined) assertAvatarHue(avatar.hue)
    if (avatar.face !== undefined) assertAvatarFace(avatar.face)
    if (avatar.glyph !== undefined && !isAvatarGlyph(avatar.glyph)) {
      throw new TeammateError('Unknown avatar face: expected one of the shared avatar options.')
    }
    return this.enqueue(() =>
      this.replaceTeammate(
        id,
        (current) => ({
          ...current,
          avatarHue: avatar.hue ?? current.avatarHue,
          avatarGlyph: avatar.glyph ?? current.avatarGlyph,
          ...(avatar.face === undefined ? {} : { avatarFace: avatar.face }),
          updatedAt: nowIso()
        }),
        author
      )
    )
  }

  /* ── Lifecycle ── */

  /** Approve a proposed teammate: `proposed` → `preparing`. */
  async approveProposal(id: string, approver: string): Promise<TeammateProfile> {
    const decider = requireNonEmpty(approver, 'An approver is required to approve a proposal.')
    return this.enqueue(() =>
      this.replaceTeammate(
        id,
        (current) => {
          assertLifecycleTransition(current, 'preparing', 'approve a proposal for')
          return {
            ...current,
            status: 'preparing',
            proposalDecidedBy: decider,
            updatedAt: nowIso()
          }
        },
        decider
      )
    )
  }

  /** Reject a proposed teammate: `proposed` → `rejected` (terminal). */
  async rejectProposal(
    id: string,
    rejecter: string,
    reason?: string
  ): Promise<TeammateProfile> {
    const decider = requireNonEmpty(rejecter, 'A rejecter is required to reject a proposal.')
    const note = String(reason ?? '').trim()
    return this.enqueue(() =>
      this.replaceTeammate(
        id,
        (current) => {
          assertLifecycleTransition(current, 'rejected', 'reject a proposal for')
          return {
            ...current,
            status: 'rejected',
            proposalDecidedBy: decider,
            updatedAt: nowIso()
          }
        },
        decider,
        note
      )
    )
  }

  /** Complete preparation: `preparing` → `ready` (able to act). */
  async markReady(id: string, author?: string): Promise<TeammateProfile> {
    return this.enqueue(() =>
      this.replaceTeammate(
        id,
        (current) => {
          assertLifecycleTransition(current, 'ready', 'mark ready')
          return { ...current, status: 'ready', updatedAt: nowIso() }
        },
        author
      )
    )
  }

  /** Pause a `ready` (or still `preparing`) teammate: → `paused`. */
  async pauseTeammate(id: string, author?: string): Promise<TeammateProfile> {
    return this.enqueue(() =>
      this.replaceTeammate(
        id,
        (current) => {
          assertLifecycleTransition(current, 'paused', 'pause')
          return { ...current, status: 'paused', updatedAt: nowIso() }
        },
        author
      )
    )
  }

  /** Resume a paused teammate: `paused` → `ready`. */
  async resumeTeammate(id: string, author?: string): Promise<TeammateProfile> {
    return this.enqueue(() =>
      this.replaceTeammate(
        id,
        (current) => {
          assertLifecycleTransition(current, 'ready', 'resume')
          return { ...current, status: 'ready', updatedAt: nowIso() }
        },
        author
      )
    )
  }

  /**
   * Terminate a teammate from any non-terminal state. A terminated
   * primary is demoted in the same revisioned change; no successor is
   * promoted automatically.
   */
  async terminateTeammate(id: string, author?: string): Promise<TeammateProfile> {
    return this.enqueue(() =>
      this.replaceTeammate(
        id,
        (current) => {
          assertLifecycleTransition(current, 'terminated', 'terminate')
          return {
            ...current,
            status: 'terminated',
            isPrimary: false,
            updatedAt: nowIso()
          }
        },
        author
      )
    )
  }

  /**
   * Delegation readiness: true only when the teammate exists and is
   * `ready` (a `paused`, proposed, preparing, terminated, or rejected
   * teammate — and an unknown id — cannot act).
   */
  async canAct(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const teammate = this.state.teammates.find((entry) => entry.id === id)
      return isTeammateReadyToAct(teammate ?? null)
    })
  }

  /* ── Organisation ── */

  /**
   * Set (or, with null, clear) a teammate's manager. Refuses an unknown
   * manager, reporting to itself, and any link that would close a
   * reporting cycle.
   */
  async setReportsTo(
    id: string,
    managerId: string | null,
    author?: string
  ): Promise<TeammateProfile> {
    const manager =
      managerId === null
        ? null
        : requireNonEmpty(managerId, 'A manager id is required (or null for no manager).')
    return this.enqueue(async () => {
      await this.ensureLoaded()
      this.requireTeammate(this.state, id)
      requireReportsTarget(this.state.teammates, id, manager)
      return this.replaceTeammate(
        id,
        (current) => ({ ...current, reportsTo: manager, updatedAt: nowIso() }),
        author
      )
    })
  }

  /** Direct reports of one manager, in stored order. */
  async listReports(managerId: string): Promise<TeammateProfile[]> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      this.requireTeammate(this.state, managerId)
      return this.state.teammates
        .filter((entry) => entry.reportsTo === managerId)
        .map(cloneProfile)
    })
  }

  /**
   * The manager chain above a teammate, nearest manager first, excluding
   * the teammate itself and ending at the teammate with no manager.
   */
  async chainOfCommand(id: string): Promise<TeammateProfile[]> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const start = this.requireTeammate(this.state, id)
      const byId = new Map(this.state.teammates.map((entry) => [entry.id, entry]))
      const chain: TeammateProfile[] = []
      const visited = new Set<string>([id])
      let cursor = start.reportsTo
      while (cursor !== null) {
        if (visited.has(cursor)) {
          throw new TeammateError('This teammate\'s reporting chain contains a cycle.')
        }
        visited.add(cursor)
        const manager = byId.get(cursor)
        if (!manager) {
          throw new TeammateError(
            `This teammate's reporting chain points to a missing teammate "${cursor}".`
          )
        }
        chain.push(cloneProfile(manager))
        cursor = manager.reportsTo
      }
      return chain
    })
  }

  /* ── Revisions ── */

  /** All revisions for one teammate, oldest (lowest seq) first. */
  async listRevisions(id: string): Promise<TeammateRevision[]> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      this.requireTeammate(this.state, id)
      return this.state.revisions
        .filter((revision) => revision.teammateId === id)
        .sort((a, b) => a.seq - b.seq)
        .map(cloneRevision)
    })
  }

  /**
   * Restore a prior configuration as a NEW revision (history is never
   * rewritten, and the restore itself can be undone by restoring the
   * revision it minted). Restores name/job/instructions/isPrimary/
   * reportsTo from the revision's prior configuration — validated
   * against the current team (manager must still exist, no cycle, a
   * non-ready teammate cannot become primary this way) — while the
   * current lifecycle status and proposal record are preserved, so a
   * restore can never resurrect or un-terminate anyone. Restoring a
   * primary demotes the current primary, revisioned like any demotion.
   */
  async restoreRevision(
    id: string,
    revisionSeq: number,
    author: string
  ): Promise<TeammateProfile> {
    const revAuthor = requireNonEmpty(author, 'An author is required to restore a revision.')
    if (!Number.isInteger(revisionSeq) || revisionSeq < 1) {
      throw new TeammateError(`Invalid revision sequence "${String(revisionSeq)}".`)
    }
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const current = this.requireTeammate(this.state, id)
      if (TERMINAL_STATUSES.includes(current.status)) {
        throw new TeammateLifecycleError(
          `This teammate is "${current.status}" and its configuration can no longer be changed.`
        )
      }
      const revision = this.state.revisions.find(
        (entry) => entry.teammateId === id && entry.seq === revisionSeq
      )
      if (!revision) {
        throw new TeammateError(`No revision ${revisionSeq} exists for this Teammate.`)
      }
      const prior = revision.priorConfig
      requireReportsTarget(this.state.teammates, id, prior.reportsTo)
      if (prior.isPrimary && current.status !== 'ready') {
        throw new TeammateLifecycleError(
          `Only a teammate in state "ready" can be primary; this one is "${current.status}".`
        )
      }
      const now = nowIso()
      const restored: TeammateProfile = {
        ...current,
        name: requireNonEmpty(prior.name, 'The revision snapshot has no name to restore.'),
        job: requireNonEmpty(prior.job, 'The revision snapshot has no job to restore.'),
        instructions: prior.instructions,
        isPrimary: prior.isPrimary,
        reportsTo: prior.reportsTo,
        updatedAt: now
      }
      let revisions = this.state.revisions
      const teammates = this.state.teammates.map((entry) => {
        if (entry.id === id) return restored
        if (restored.isPrimary && entry.isPrimary) {
          const demoted: TeammateProfile = { ...entry, isPrimary: false, updatedAt: now }
          revisions = appendRevision(revisions, entry, demoted, revAuthor, now)
          return demoted
        }
        return entry
      })
      revisions = appendRevision(
        revisions,
        current,
        restored,
        revAuthor,
        now,
        `Restored configuration from revision ${revisionSeq}`
      )
      await this.commit({ teammates, facts: this.state.facts, revisions })
      return cloneProfile(restored)
    })
  }

  /* ── Workload (derived from stored facts; no new storage) ── */

  /**
   * Per-teammate own-fact counts (shared facts are nobody's workload).
   * With `teammateId`, a one-element list for that teammate; without,
   * one entry per teammate in stored order.
   */
  async workloadCounts(teammateId?: string): Promise<TeammateWorkloadCounts[]> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const targets =
        teammateId === undefined
          ? this.state.teammates
          : [this.requireTeammate(this.state, teammateId)]
      return targets.map((teammate) => {
        const byKind: Record<FactKind, number> = {
          preference: 0,
          rule: 0,
          fact: 0,
          worklog: 0
        }
        let totalFacts = 0
        let latestWorklogAt: string | null = null
        for (const fact of this.state.facts) {
          if (fact.teammateId !== teammate.id) continue
          byKind[fact.kind] += 1
          totalFacts += 1
          if (fact.kind === 'worklog' && (latestWorklogAt === null || fact.createdAt > latestWorklogAt)) {
            latestWorklogAt = fact.createdAt
          }
        }
        return { teammateId: teammate.id, totalFacts, byKind, latestWorklogAt }
      })
    })
  }

  /**
   * Store one fact. `teammateId` resolution:
   * - explicit id: that teammate's own fact (the teammate must exist);
   * - `null`: a shared fact, visible to every teammate;
   * - `undefined` (omitted): the primary teammate's own fact — throws when
   *   no primary exists.
   * `source` defaults to a chat statement.
   */
  async remember(input: {
    teammateId?: string | null
    kind: FactKind
    text: string
    source?: 'chat' | 'routine' | 'system'
  }): Promise<TeammateFact> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const kind = input?.kind
      if (!isFactKind(kind)) {
        throw new TeammateError(
          `Unknown fact kind "${String(kind ?? '')}": expected one of ${FACT_KINDS.join(', ')}.`
        )
      }
      const text = requireNonEmpty(input?.text, 'A remembered fact needs text.')
      const source = input?.source ?? 'chat'
      if (!isFactSource(source)) {
        throw new TeammateError(
          `Unknown fact source "${String(source)}": expected one of ${FACT_SOURCES.join(', ')}.`
        )
      }
      let teammateId: string | null
      if (input?.teammateId === undefined) {
        teammateId = this.requirePrimary(this.state).id
      } else if (input.teammateId === null) {
        teammateId = null
      } else {
        this.requireTeammate(this.state, input.teammateId)
        teammateId = input.teammateId
      }
      const fact = newFact(teammateId, kind, text, source)
      await this.commit({
        teammates: this.state.teammates,
        facts: [...this.state.facts, fact],
        revisions: this.state.revisions
      })
      return cloneFact(fact)
    })
  }

  /** A teammate's own facts plus the shared facts, oldest first. */
  async recall(teammateId: string): Promise<TeammateFact[]> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      this.requireTeammate(this.state, teammateId)
      return chronological(
        this.state.facts.filter(
          (fact) => fact.teammateId === teammateId || fact.teammateId === null
        )
      ).map(cloneFact)
    })
  }

  /** Only the facts shared across all teammates, oldest first. */
  async recallShared(): Promise<TeammateFact[]> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      return chronological(
        this.state.facts.filter((fact) => fact.teammateId === null)
      ).map(cloneFact)
    })
  }

  /** Correct a fact's text in place, keeping its kind, owner, and dates. */
  async correctFact(factId: string, newText: string): Promise<TeammateFact> {
    const text = requireNonEmpty(newText, 'A corrected fact needs text.')
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const at = this.state.facts.findIndex((fact) => fact.id === factId)
      if (at === -1) {
        throw new TeammateError(`No Teammate fact with id "${String(factId ?? '')}" exists.`)
      }
      const updated: TeammateFact = {
        ...this.state.facts[at]!,
        text,
        updatedAt: nowIso()
      }
      const facts = [...this.state.facts]
      facts[at] = updated
      await this.commit({ teammates: this.state.teammates, facts, revisions: this.state.revisions })
      return cloneFact(updated)
    })
  }

  /** Forget one fact. Returns false when no such fact exists. */
  async forgetFact(factId: string): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const facts = this.state.facts.filter((fact) => fact.id !== factId)
      if (facts.length === this.state.facts.length) return false
      await this.commit({ teammates: this.state.teammates, facts, revisions: this.state.revisions })
      return true
    })
  }

  /** Append a dated worklog entry to a teammate's own memory. */
  async logWork(teammateId: string, text: string): Promise<TeammateFact> {
    const trimmed = requireNonEmpty(text, 'A worklog entry needs text.')
    return this.enqueue(async () => {
      await this.ensureLoaded()
      this.requireTeammate(this.state, teammateId)
      const fact = newFact(teammateId, 'worklog', trimmed, 'system')
      await this.commit({
        teammates: this.state.teammates,
        facts: [...this.state.facts, fact],
        revisions: this.state.revisions
      })
      return cloneFact(fact)
    })
  }

  /**
   * The chat-style "what do you remember" answer for one teammate: own and
   * shared facts grouped under labelled sections by kind, with recent work
   * capped at the last ten entries.
   */
  async renderMemoryDigest(teammateId: string): Promise<string> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      this.requireTeammate(this.state, teammateId)
      return buildDigest(
        this.state.facts.filter((fact) => fact.teammateId === teammateId),
        this.state.facts.filter((fact) => fact.teammateId === null)
      )
    })
  }

  /**
   * A profile document another part of the system can load as a file:
   * the teammate's name, job, instructions, and memory digest.
   */
  async renderProfileMarkdown(teammateId: string): Promise<string> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const teammate = this.requireTeammate(this.state, teammateId)
      const digest = buildDigest(
        this.state.facts.filter((fact) => fact.teammateId === teammateId),
        this.state.facts.filter((fact) => fact.teammateId === null)
      )
      return [
        `# ${teammate.name}`,
        '',
        '## Job',
        '',
        teammate.job,
        '',
        '## Instructions',
        '',
        teammate.instructions,
        '',
        '## Memory',
        '',
        digest,
        ''
      ].join('\n')
    })
  }

  /**
   * Compact prompt context for the primary teammate only: name, job,
   * instructions, and rules / preferences / facts from the primary's own
   * memory plus the shared memory (worklog excluded), bounded to
   * `maxChars` with a trailing truncation marker when cut. Returns ''
   * when no teammate is primary, or when the primary is not `ready`
   * (e.g. paused) and so cannot act.
   */
  async renderPromptContext(maxChars = 1500): Promise<string> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const primary = this.state.teammates.find((entry) => entry.isPrimary)
      if (!primary || primary.status !== 'ready') return ''
      const facts = this.state.facts.filter(
        (fact) => fact.teammateId === primary.id || fact.teammateId === null
      )
      return buildPromptContext(primary, facts, maxChars)
    })
  }

  /**
   * Remove a teammate's profile, its own facts, and its revisions.
   * Shared facts remain: they describe the person, not the deleted
   * teammate. When the deleted teammate was primary, no other teammate
   * is promoted automatically. Direct reports of the deleted teammate
   * have their manager cleared (revisioned) rather than left pointing
   * at a teammate that no longer exists.
   */
  async deleteTeammate(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      if (!this.state.teammates.some((entry) => entry.id === id)) return false
      const now = nowIso()
      let revisions = this.state.revisions.filter((revision) => revision.teammateId !== id)
      const teammates = this.state.teammates
        .filter((entry) => entry.id !== id)
        .map((entry) => {
          if (entry.reportsTo !== id) return entry
          const cleared: TeammateProfile = { ...entry, reportsTo: null, updatedAt: now }
          revisions = appendRevision(revisions, entry, cleared, 'system', now)
          return cleared
        })
      await this.commit({
        teammates,
        facts: this.state.facts.filter((fact) => fact.teammateId !== id),
        revisions
      })
      return true
    })
  }
}
