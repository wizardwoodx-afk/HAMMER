/**
 * SelfImpulse — the coworker registry (coworkEngine).
 *
 * The registry is the employer's desk: it hires, re-titles, re-orgs, pauses,
 * resumes and retires the company's AI coworkers, and keeps the books on
 * what each of them spends.
 *
 * ## The record
 *
 * A `CoworkerRecord` is the full employment file: identity (id, name, glyph,
 * accent hue), role and title, org-chart position (`reportsTo`), model
 * assignment (provider, model, reasoning effort, backup chain), lifecycle and
 * runtime status, the default permission envelope copied from the role
 * taxonomy at hire, monthly budget accounting, the provisioned workspace and
 * sphragis identity key, and the instructions bundle the workspace owns.
 *
 * ## The hire flow
 *
 * Hiring goes through a two-sided flow. `hire(input, …)` with
 * `requiresApproval: true` creates a `hire_coworker` approval in nomos whose
 * payload is the **exact validated input**, and returns no record — the
 * company is still deciding. When a human approves,
 * `completeHire(approvalId)` replays that payload verbatim: it provisions the
 * workspace through the injected `WorkspaceProvisioner` (implemented by
 * `@main/workspace`), mints the coworker's sphragis identity key, and lands
 * the record in the `active` lifecycle. `hire` with `requiresApproval:
 * false` runs the same provisioning path immediately. Replaying an approval
 * twice throws `CONFLICT` — the replay guard scans the event log for the
 * `coworker_hired` event carrying that approval id.
 *
 * ## The lifecycle
 *
 * ```text
 *              ┌──────────────┐
 *   (hire) ──▶ │ provisioning │ ──▶ active ⇄ paused
 *              └──────────────┘        │  │
 *                                      ▼  ▼
 *              rejected retire ──▶ retiring ──▶ retired
 *              approval reverts ▲
 * ```
 *
 * Illegal transitions throw `CONFLICT`. Retiring a coworker who still has
 * open tasks first creates a `retire_coworker` approval and parks the
 * coworker in `retiring`; a later `retire` call completes the retirement
 * once the tasks are closed and the approval is approved, or reverts to the
 * previous lifecycle when the approval is rejected or cancelled.
 *
 * ## Persistence
 *
 * Event-sourced: every mutation appends an event to the `coworkers` stream
 * of the injected `EventStore` first, then mirrors the record map into the
 * injected atomic JSON state file. The registry is single-writer: all
 * mutations run on an internal chain, so a concurrent hire and rename can
 * never interleave. The in-memory mirror is what the synchronous accessors
 * (`orgChart`, `validateReportsChain`, `toSummary`) read — await `ready()`
 * (or any async method) before using them in a fresh process.
 *
 * ## Month accounting
 *
 * `spentMonthMicros` is the spend accumulated in the **current calendar
 * month (UTC)**. The month key is derived from the spend events themselves
 * (lazily hydrated from the log on first spend, then maintained in memory),
 * so a restart mid-month keeps accumulating and the first spend of a new
 * month resets the counter — the event `coworker_spend_recorded` carries the
 * month key and the reset flag for audit.
 */

import {
  SelfImpulseError,
  isId,
  newId,
  zCoworkerLifecycle,
  zCoworkerStatus,
  zId,
  zIsoDate,
  zPermissionRule,
  zProviderId,
  zReasoningEffort,
  zRole,
  type Approval,
  type CoworkerId,
  type CoworkerLifecycle,
  type CoworkerStatus,
  type CoworkerSummary,
  type KeyId,
  type PermissionRule,
  type ProviderId,
  type Role,
  type WorkspaceId,
  isSelfImpulseError
} from '@shared/contracts'
import { z } from 'zod'
import type { AtomicJsonFile, ApprovalQueue, EventStore, KeyStore } from './ports'
import {
  assertNameAvailable,
  nameKey,
  normalizeAccentHue,
  normalizeName,
  normalizeTitle,
  validateGlyph,
  validateInstructionPath,
  validateInstructions,
  validateModel,
  validateProvider,
  validateReasoningEffort
} from './naming'
import { defaultPermissionsForRole, isKnownRole } from './roles'
import { buildOrgChart, wouldCreateCycle, type OrgChartView } from './org-chart'
import { zResponsibility, type Responsibility } from './responsibilities'

/** Event stream the registry appends its audit trail to. */
const COWORKERS_STREAM = 'coworkers'

/**
 * Legal lifecycle transitions. Anything not listed throws `CONFLICT`.
 * `retiring → active/paused` exists for the revert path when a retire
 * approval is rejected or cancelled.
 */
const LIFECYCLE_TRANSITIONS: Readonly<
  Record<CoworkerLifecycle, readonly CoworkerLifecycle[]>
> = {
  draft: ['provisioning'],
  pending_approval: ['provisioning'],
  provisioning: ['active'],
  active: ['paused', 'retiring'],
  paused: ['active', 'retiring'],
  retiring: ['retired', 'active', 'paused'],
  retired: []
}

const COWORKER_STATUSES: readonly CoworkerStatus[] = [
  'offline',
  'idle',
  'busy',
  'waiting',
  'blocked'
]

/** Default reasoning effort applied at hire when no explicit choice exists. */
const DEFAULT_REASONING_EFFORT: CoworkerRecord['reasoningEffort'] = 'medium'

/** Longest approval summary accepted by the nomos approval queue. */
const MAX_SUMMARY_CHARS = 280

// ---------------------------------------------------------------------------
// Record shape + persisted state schema
// ---------------------------------------------------------------------------

/** One markdown file of a coworker's instructions bundle, as provisioned. */
export interface InstructionFile {
  /** Workspace-relative path, forward slashes, e.g. `INSTRUCTIONS.md`. */
  path: string
  /** Full file content. */
  content: string
  /** Monotonic per-file revision, bumped on every instructions update. */
  revision: number
  updatedAt: string
}

/**
 * The complete employment record. The `responsibilities` array is the
 * hire-time snapshot (a fresh hire carries none); the live responsibility
 * lifecycle is owned by `ResponsibilityLedger`.
 */
export interface CoworkerRecord {
  id: CoworkerId
  name: string
  role: Role
  title: string
  reportsTo: CoworkerId | null
  provider: ProviderId
  model: string
  reasoningEffort: 'minimal' | 'low' | 'medium' | 'high'
  backupModels: Array<{ provider: ProviderId; model: string }>
  lifecycle: CoworkerLifecycle
  status: CoworkerStatus
  accentHue: number
  glyph: string
  permissions: PermissionRule[]
  budgetMonthlyMicros: number
  spentMonthMicros: number
  workspaceId: WorkspaceId
  identityKeyId: KeyId
  instructionsBundle: InstructionFile[]
  responsibilities: Responsibility[]
  createdAt: string
  updatedAt: string
}

/** The input to `hire` — also the exact replayable approval payload. */
export interface HireInput {
  name: string
  role: Role
  title: string
  reportsTo: CoworkerId | null
  provider: ProviderId
  model: string
  instructions: string
  glyph: string
  accentHue: number
  requiresApproval: boolean
}

/**
 * Port through which the registry asks the task-owning module (core) how
 * many open tasks a coworker has. Tasks live in `@main/core`, which imports
 * this module — so the dependency is inverted here per the architecture
 * conventions. When the port is absent, retirement assumes zero open tasks.
 */
export interface OpenTaskCounter {
  openTaskCount(coworkerId: CoworkerId): Promise<number>
}

/** Persisted state shape: the record map keyed by coworker id. */
export interface CoworkersFileState {
  coworkers: Record<string, CoworkerRecord>
}

const zInstructionFile = z.object({
  path: z.string().min(1).max(256),
  content: z.string(),
  revision: z.number().int().nonnegative(),
  updatedAt: zIsoDate
})

const zBackupModel = z.object({
  provider: zProviderId,
  model: z.string().min(1).max(128)
})

/** Runtime contract for one coworker record. */
export const zCoworkerRecord = z.object({
  id: zId('cwk'),
  name: z.string().min(1).max(64),
  role: zRole,
  title: z.string().max(96),
  reportsTo: zId('cwk').nullable(),
  provider: zProviderId,
  model: z.string().min(1).max(128),
  reasoningEffort: zReasoningEffort,
  backupModels: z.array(zBackupModel).max(4),
  lifecycle: zCoworkerLifecycle,
  status: zCoworkerStatus,
  accentHue: z.number().int().min(0).max(360),
  glyph: z.string().max(4),
  permissions: z.array(zPermissionRule),
  budgetMonthlyMicros: z.number().int().nonnegative(),
  spentMonthMicros: z.number().int().nonnegative(),
  workspaceId: zId('wsp'),
  identityKeyId: zId('key'),
  instructionsBundle: z.array(zInstructionFile),
  responsibilities: z.array(zResponsibility),
  createdAt: zIsoDate,
  updatedAt: zIsoDate
})

/** Runtime contract for the whole registry state file. */
export const zCoworkersFileState = z.object({
  coworkers: z.record(z.string(), zCoworkerRecord)
})

/** Parse and validate the persisted registry state (for the storage boundary). */
export function validateCoworkersFileState(raw: unknown): CoworkersFileState {
  const parsed = zCoworkersFileState.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'coworker registry state failed validation', {
      details: { issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) }
    })
  }
  return parsed.data as CoworkersFileState
}

/** The real empty state: no coworker has been hired yet. */
export function emptyCoworkersFileState(): CoworkersFileState {
  return { coworkers: {} }
}

/** Payload stored on a `retire_coworker` approval. */
interface RetirePayload {
  coworkerId: string
  openTaskCount: number
  /** The lifecycle the coworker came from, for revert on rejection. */
  fromLifecycle: 'active' | 'paused'
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function assertCoworkerId(coworkerId: string): CoworkerId {
  if (!isId(coworkerId, 'cwk')) {
    throw new SelfImpulseError('INVALID_INPUT', 'coworkerId must be a cwk_-prefixed id', {
      details: { coworkerId: String(coworkerId) }
    })
  }
  return coworkerId as CoworkerId
}

function assertApprovalId(approvalId: string): void {
  if (typeof approvalId !== 'string' || approvalId.length < 1 || approvalId.length > 64) {
    throw new SelfImpulseError('INVALID_INPUT', 'approvalId must be a string of 1..64 characters')
  }
}

/** UTC calendar month key (`2026-01`) for a wall-clock millisecond value. */
function utcMonthKey(atMs: number): string {
  return new Date(atMs).toISOString().slice(0, 7)
}

function assertLegalLifecycle(from: CoworkerLifecycle, to: CoworkerLifecycle): void {
  const legal = LIFECYCLE_TRANSITIONS[from].includes(to)
  if (!legal) {
    throw new SelfImpulseError(
      'CONFLICT',
      `illegal coworker lifecycle transition ${from} → ${to}`,
      { details: { from, to } }
    )
  }
}

function describeError(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

/**
 * The employer's desk. Construct it with the engine's `EventStore`, the
 * coworker record state file (see `validateCoworkersFileState` /
 * `emptyCoworkersFileState` for the storage-boundary hooks), the nomos
 * `ApprovalQueue`, the sphragis `KeyStore`, and a `WorkspaceProvisioner`
 * (implemented by `@main/workspace`). `openTasks` and `now` are optional
 * ports; `now` defaults to the real clock and is injectable for tests.
 */
export class CoworkerRegistry {
  readonly #store: EventStore
  readonly #state: AtomicJsonFile<CoworkersFileState>
  readonly #approvals: ApprovalQueue
  readonly #keys: KeyStore
  readonly #workspaceProvisioner: WorkspaceProvisioner
  readonly #openTasks: OpenTaskCounter | null
  readonly #now: () => number
  readonly #loaded: Promise<void>

  /** coworkerId → record, insertion follows state-file writes; frozen records. */
  readonly #mirror = new Map<string, CoworkerRecord>()
  /**
   * coworkerId → UTC month key of the last recorded spend, lazily hydrated
   * from the event log (see module doc "Month accounting"). Null until then.
   */
  #spendMonths: Map<string, string> | null = null
  /** Serializes mutations so event-append + state-mirror pairs never interleave. */
  #tail: Promise<unknown> = Promise.resolve()

  constructor(opts: {
    store: EventStore
    state: AtomicJsonFile<CoworkersFileState>
    approvals: ApprovalQueue
    keys: KeyStore
    workspaceProvisioner: WorkspaceProvisioner
    openTasks?: OpenTaskCounter
    now?: () => number
  }) {
    if (!opts || !opts.store || !opts.state || !opts.approvals || !opts.keys || !opts.workspaceProvisioner) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'CoworkerRegistry requires store, state, approvals, keys and a workspace provisioner'
      )
    }
    this.#store = opts.store
    this.#state = opts.state
    this.#approvals = opts.approvals
    this.#keys = opts.keys
    this.#workspaceProvisioner = opts.workspaceProvisioner
    this.#openTasks = opts.openTasks ?? null
    this.#now = opts.now ?? Date.now
    this.#loaded = this.#load()
    this.#loaded.catch(() => undefined)
  }

  /** Resolves once the persisted record map has been loaded. */
  ready(): Promise<void> {
    return this.#loaded
  }

  // ---------------------------------------------------------------------------
  // Hiring
  // ---------------------------------------------------------------------------

  /**
   * Hire a coworker. With `requiresApproval: true` this creates a
   * `hire_coworker` approval carrying the full validated input as its
   * replayable payload and returns `{ record: null, approval }` — the hire
   * completes when a human approves and `completeHire` replays it. With
   * `requiresApproval: false` the provisioning runs immediately and
   * `{ record, approval: null }` comes back.
   */
  async hire(input: HireInput): Promise<{ record: CoworkerRecord | null; approval: Approval | null }> {
    await this.#loaded
    const validated = this.#validateHireInput(input)
    if (!validated.requiresApproval) {
      const record = await this.#enqueue(() => this.#provision(validated, null))
      return { record, approval: null }
    }
    return this.#enqueue(async () => {
      assertNameAvailable(this.#namesInMirror(), validated.name)
      this.#assertManagerValid(validated.reportsTo)
      const summary = `Hire ${validated.name} (${validated.role}) — ${validated.provider}/${validated.model}`.slice(
        0,
        MAX_SUMMARY_CHARS
      )
      const approval = await this.#approvals.create({
        type: 'hire_coworker',
        payload: validated,
        requestedBy: null,
        summary
      })
      await this.#store.append(COWORKERS_STREAM, 'coworker_hire_requested', {
        name: validated.name,
        role: validated.role,
        requiresApproval: true,
        approvalId: approval.id
      })
      return { record: null, approval }
    })
  }

  /**
   * Replay an approved `hire_coworker` approval: provisions the workspace,
   * mints the identity key, lands the record `active`. Throws
   * `APPROVAL_NOT_FOUND` for unknown ids, `APPROVAL_REQUIRED` while still
   * pending, `HIRE_REJECTED` when the approval was rejected or cancelled,
   * and `CONFLICT` when this approval has already been replayed.
   */
  async completeHire(approvalId: string): Promise<CoworkerRecord> {
    await this.#loaded
    assertApprovalId(approvalId)
    return this.#enqueue(async () => {
      const approval = await this.#approvals.get(approvalId)
      if (!approval) {
        throw new SelfImpulseError('APPROVAL_NOT_FOUND', `no approval ${approvalId}`, {
          details: { approvalId }
        })
      }
      if (approval.type !== 'hire_coworker') {
        throw new SelfImpulseError(
          'INVALID_INPUT',
          `approval ${approvalId} is a ${approval.type}, not a hire approval`,
          { details: { approvalId, type: approval.type } }
        )
      }
      if (approval.status === 'pending' || approval.status === 'revision_requested') {
        throw new SelfImpulseError(
          'APPROVAL_REQUIRED',
          `hire approval ${approvalId} is still ${approval.status}`,
          { details: { approvalId, status: approval.status } }
        )
      }
      if (approval.status === 'rejected' || approval.status === 'cancelled') {
        throw new SelfImpulseError(
          'HIRE_REJECTED',
          `hire approval ${approvalId} was ${approval.status}`,
          { details: { approvalId, status: approval.status } }
        )
      }
      const alreadyReplayed = await this.#hasReplayedHire(approvalId)
      if (alreadyReplayed) {
        throw new SelfImpulseError(
          'CONFLICT',
          `hire approval ${approvalId} has already been replayed`,
          { details: { approvalId } }
        )
      }
      const payload = await this.#approvals.replayPayload<HireInput>(approvalId)
      if (!payload) {
        throw new SelfImpulseError('INTERNAL', `approved approval ${approvalId} lost its payload`)
      }
      const validated = this.#validateHireInput(payload)
      return this.#provision(validated, approvalId)
    })
  }

  /**
   * The provisioning pipeline shared by the direct and approved hire paths.
   * Must run on the mutation chain. Appends `coworker_provision_started`,
   * provisions the workspace, mints the sphragis identity key, appends
   * `coworker_hired`, then mirrors the record. A provisioning failure
   * appends `coworker_provision_failed` and rethrows — no record is created,
   * so the name stays available.
   */
  async #provision(validated: HireInput, approvalId: string | null): Promise<CoworkerRecord> {
    assertNameAvailable(this.#namesInMirror(), validated.name)
    this.#assertManagerValid(validated.reportsTo)

    await this.#store.append(COWORKERS_STREAM, 'coworker_provision_started', {
      name: validated.name,
      role: validated.role,
      approvalId
    })

    let workspaceId: WorkspaceId
    let instructionFiles: InstructionFile[]
    let identityKeyId: KeyId
    try {
      const provisioned = await this.#workspaceProvisioner.provision({
        coworkerName: validated.name,
        instructions: validated.instructions
      })
      const checked = this.#validateProvisioned(provisioned)
      workspaceId = checked.workspaceId
      instructionFiles = checked.instructionFiles
      // Mint the coworker's sphragis identity key. The KeyStore is a rotating
      // seal: minting makes this key the active one, and the previous seal
      // retires (it verifies forever). The label ties the key to the
      // coworker in the key registry for provenance.
      const keyRecord = await this.#keys.createNamedKey(`coworker:${validated.name}`)
      identityKeyId = keyRecord.keyId as KeyId
    } catch (e) {
      await this.#store.append(COWORKERS_STREAM, 'coworker_provision_failed', {
        name: validated.name,
        approvalId,
        reason: describeError(e)
      })
      if (isSelfImpulseError(e)) throw e
      throw new SelfImpulseError(
        'HIRE_REJECTED',
        `provisioning failed for "${validated.name}": ${describeError(e)}`,
        { details: { name: validated.name, reason: describeError(e) } }
      )
    }

    const coworkerId = newId<CoworkerId>('cwk')
    const nowIso = new Date(this.#now()).toISOString()
    const record: CoworkerRecord = {
      id: coworkerId,
      name: validated.name,
      role: validated.role,
      title: validated.title,
      reportsTo: validated.reportsTo,
      provider: validated.provider,
      model: validated.model,
      reasoningEffort: DEFAULT_REASONING_EFFORT,
      backupModels: [],
      lifecycle: 'active',
      status: 'offline',
      accentHue: validated.accentHue,
      glyph: validated.glyph,
      permissions: defaultPermissionsForRole(validated.role),
      budgetMonthlyMicros: 0,
      spentMonthMicros: 0,
      workspaceId,
      identityKeyId,
      instructionsBundle: instructionFiles.map((f) => ({ ...f })),
      responsibilities: [],
      createdAt: nowIso,
      updatedAt: nowIso
    }

    await this.#store.append(COWORKERS_STREAM, 'coworker_hired', {
      coworkerId,
      name: record.name,
      role: record.role,
      title: record.title,
      reportsTo: record.reportsTo,
      provider: record.provider,
      model: record.model,
      workspaceId,
      identityKeyId,
      approvalId
    })

    const next = await this.#state.mutate((current) => {
      if (current.coworkers[coworkerId]) {
        throw new SelfImpulseError('INTERNAL', 'coworker id collision in state file', {
          details: { coworkerId }
        })
      }
      for (const existing of Object.values(current.coworkers)) {
        if (nameKey(existing.name) === nameKey(record.name)) {
          throw new SelfImpulseError(
            'CONFLICT',
            `a coworker named "${record.name}" already exists`,
            { details: { name: record.name } }
          )
        }
      }
      return { coworkers: { ...current.coworkers, [coworkerId]: record } }
    })
    this.#syncMirror(next)
    return this.#cloneRecord(this.#requireRecord(coworkerId))
  }

  /** Validate the provisioner's output against its structural contract. */
  #validateProvisioned(provisioned: {
    workspaceId: WorkspaceId
    instructionFiles: InstructionFile[]
  }): { workspaceId: WorkspaceId; instructionFiles: InstructionFile[] } {
    if (!provisioned || typeof provisioned !== 'object') {
      throw new SelfImpulseError('INTERNAL', 'workspace provisioner returned nothing')
    }
    if (!isId(provisioned.workspaceId, 'wsp')) {
      throw new SelfImpulseError('INTERNAL', 'workspace provisioner returned an invalid workspace id')
    }
    if (!Array.isArray(provisioned.instructionFiles) || provisioned.instructionFiles.length === 0) {
      throw new SelfImpulseError(
        'INTERNAL',
        'workspace provisioner returned no instruction files'
      )
    }
    const files: InstructionFile[] = provisioned.instructionFiles.map((file) => {
      if (!file || typeof file !== 'object') {
        throw new SelfImpulseError('INTERNAL', 'instruction file entry is not an object')
      }
      validateInstructionPath(file.path)
      if (typeof file.content !== 'string') {
        throw new SelfImpulseError('INTERNAL', 'instruction file content must be a string')
      }
      if (!Number.isInteger(file.revision) || file.revision < 0) {
        throw new SelfImpulseError('INTERNAL', 'instruction file revision must be a non-negative integer')
      }
      if (typeof file.updatedAt !== 'string' || Number.isNaN(Date.parse(file.updatedAt))) {
        throw new SelfImpulseError('INTERNAL', 'instruction file updatedAt must be an ISO date')
      }
      return { path: file.path, content: file.content, revision: file.revision, updatedAt: file.updatedAt }
    })
    return { workspaceId: provisioned.workspaceId, instructionFiles: files }
  }

  /** True when a `coworker_hired` event already carries this approval id. */
  async #hasReplayedHire(approvalId: string): Promise<boolean> {
    const events = await this.#store.read(COWORKERS_STREAM)
    for (const event of events) {
      if (event.kind !== 'coworker_hired') continue
      const body = event.body as { approvalId?: unknown }
      if (body && typeof body === 'object' && body.approvalId === approvalId) return true
    }
    return false
  }

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------

  /** One coworker's record, or null when the id is unknown. */
  async get(id: CoworkerId): Promise<CoworkerRecord | null> {
    await this.#loaded
    const coworkerId = assertCoworkerId(id)
    const record = this.#mirror.get(coworkerId)
    return record ? this.#cloneRecord(record) : null
  }

  /**
   * All coworkers ordered by creation time (id as tiebreak). With
   * `includeRetired: false`, retired coworkers are omitted.
   */
  async list(includeRetired: boolean): Promise<CoworkerRecord[]> {
    await this.#loaded
    return this.#sortedRecords()
      .filter((record) => includeRetired || record.lifecycle !== 'retired')
      .map((record) => this.#cloneRecord(record))
  }

  /**
   * The coworkers currently reporting to `id`, ordered by creation time.
   * Retired coworkers report to nobody — they are excluded; the org chart
   * keeps the full structural view instead.
   */
  async reports(id: CoworkerId): Promise<CoworkerRecord[]> {
    await this.#loaded
    const coworkerId = assertCoworkerId(id)
    return this.#sortedRecords()
      .filter((record) => record.reportsTo === coworkerId && record.lifecycle !== 'retired')
      .map((record) => this.#cloneRecord(record))
  }

  /**
   * The renderer-facing summary projection: identity, model assignment,
   * lifecycle, status, budgets. Drops permissions, workspace and key ids,
   * the instructions bundle and the responsibility snapshot.
   */
  toSummary(record: CoworkerRecord): CoworkerSummary {
    return {
      id: record.id,
      name: record.name,
      role: record.role,
      title: record.title,
      reportsTo: record.reportsTo,
      provider: record.provider,
      model: record.model,
      backupModels: record.backupModels.map((b) => ({ ...b })),
      lifecycle: record.lifecycle,
      status: record.status,
      accentHue: record.accentHue,
      glyph: record.glyph,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      budgetMonthlyMicros: record.budgetMonthlyMicros,
      spentMonthMicros: record.spentMonthMicros
    }
  }

  // ---------------------------------------------------------------------------
  // Updates
  // ---------------------------------------------------------------------------

  /**
   * Apply a partial update. Fields not present in the patch are left
   * untouched. Changing `reportsTo` validates the org chart (no cycles, the
   * manager must exist and not be retired). Changing `role` intentionally
   * does **not** reset the permission envelope — hand-edited policy survives
   * a re-title. A retired coworker is frozen (`COWORKER_INACTIVE`).
   */
  async update(
    id: CoworkerId,
    patch: {
      name?: string
      title?: string
      role?: Role
      provider?: ProviderId
      model?: string
      reasoningEffort?: CoworkerRecord['reasoningEffort']
      reportsTo?: CoworkerId | null
      instructions?: string
      backupModels?: CoworkerRecord['backupModels']
    }
  ): Promise<CoworkerRecord> {
    await this.#loaded
    const coworkerId = assertCoworkerId(id)
    if (!patch || typeof patch !== 'object' || Object.keys(patch).length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'update patch must contain at least one field')
    }
    // Validate everything up front so a bad patch cannot half-apply.
    const wants = (field: string): boolean => Object.prototype.hasOwnProperty.call(patch, field)
    const name = wants('name') ? normalizeName(patch.name as string) : undefined
    const title = wants('title') ? normalizeTitle(patch.title as string) : undefined
    const role = wants('role') ? (this.#assertKnownRole(patch.role as string) as Role) : undefined
    const provider = wants('provider') ? validateProvider(patch.provider as string) : undefined
    const model = wants('model') ? validateModel(patch.model as string) : undefined
    const reasoningEffort = wants('reasoningEffort')
      ? validateReasoningEffort(patch.reasoningEffort as string)
      : undefined
    const reportsTo = wants('reportsTo')
      ? patch.reportsTo === null
        ? null
        : assertCoworkerId(patch.reportsTo as string)
      : undefined
    const instructions = wants('instructions')
      ? validateInstructions(patch.instructions as string)
      : undefined
    const backupModels = wants('backupModels')
      ? this.#validateBackupModels(patch.backupModels as CoworkerRecord['backupModels'])
      : undefined

    return this.#enqueue(async () => {
      const record = this.#requireRecord(coworkerId)
      if (record.lifecycle === 'retired') {
        throw new SelfImpulseError(
          'COWORKER_INACTIVE',
          `coworker ${record.name} is retired and cannot be updated`,
          { details: { coworkerId, lifecycle: record.lifecycle } }
        )
      }
      if (name !== undefined && nameKey(name) !== nameKey(record.name)) {
        assertNameAvailable(this.#namesInMirrorExcept(coworkerId), name)
      }
      if (reportsTo !== undefined && reportsTo !== null) {
        this.#assertManagerValid(reportsTo)
        const chain = this.validateReportsChain(coworkerId, reportsTo)
        if (!chain.ok) {
          if (chain.cycle) {
            throw new SelfImpulseError(
              'COWORKER_CYCLE',
              `setting ${record.name}'s manager to ${reportsTo} would create a reporting cycle`,
              { details: { coworkerId, reportsTo } }
            )
          }
          throw new SelfImpulseError('COWORKER_NOT_FOUND', `manager ${reportsTo} does not exist`, {
            details: { coworkerId, reportsTo }
          })
        }
      }

      const changed: Record<string, unknown> = {}
      if (name !== undefined && name !== record.name) changed.name = { from: record.name, to: name }
      if (title !== undefined && title !== record.title) changed.title = { from: record.title, to: title }
      if (role !== undefined && role !== record.role) changed.role = { from: record.role, to: role }
      if (provider !== undefined && provider !== record.provider) {
        changed.provider = { from: record.provider, to: provider }
      }
      if (model !== undefined && model !== record.model) changed.model = { from: record.model, to: model }
      if (reasoningEffort !== undefined && reasoningEffort !== record.reasoningEffort) {
        changed.reasoningEffort = { from: record.reasoningEffort, to: reasoningEffort }
      }
      if (reportsTo !== undefined && reportsTo !== record.reportsTo) {
        changed.reportsTo = { from: record.reportsTo, to: reportsTo }
      }
      if (backupModels !== undefined) changed.backupModels = { count: backupModels.length }
      if (instructions !== undefined) {
        changed.instructions = {
          chars: instructions.length,
          previousChars: record.instructionsBundle.reduce((sum, f) => sum + f.content.length, 0)
        }
      }

      const nowIso = new Date(this.#now()).toISOString()
      const updated: CoworkerRecord = {
        ...record,
        name: name ?? record.name,
        title: title ?? record.title,
        role: role ?? record.role,
        provider: provider ?? record.provider,
        model: model ?? record.model,
        reasoningEffort: reasoningEffort ?? record.reasoningEffort,
        reportsTo: reportsTo === undefined ? record.reportsTo : reportsTo,
        backupModels: backupModels ?? record.backupModels,
        instructionsBundle:
          instructions === undefined
            ? record.instructionsBundle
            : this.#rewriteInstructionsBundle(record, instructions, nowIso),
        updatedAt: nowIso
      }

      await this.#store.append(COWORKERS_STREAM, 'coworker_updated', {
        coworkerId,
        fields: Object.keys(changed),
        changed
      })
      await this.#mutateRecord(coworkerId, updated)
      return this.#cloneRecord(updated)
    })
  }

  /**
   * The instructions bundle rewrite: the new document replaces the bundle's
   * primary file (the first provisioned path) with a bumped revision. The
   * workspace module owns the on-disk files; this mirror records what the
   * coworker's instructions now are.
   */
  #rewriteInstructionsBundle(
    record: CoworkerRecord,
    instructions: string,
    nowIso: string
  ): InstructionFile[] {
    if (record.instructionsBundle.length === 0) {
      throw new SelfImpulseError('INTERNAL', 'coworker record has no instructions bundle to rewrite')
    }
    const primary = record.instructionsBundle[0]
    const revision =
      record.instructionsBundle.reduce((max, file) => Math.max(max, file.revision), 0) + 1
    return [{ path: primary.path, content: instructions, revision, updatedAt: nowIso }]
  }

  /**
   * Replace a coworker's permission envelope wholesale (the policy center's
   * per-coworker rule editor). Rules are validated against the shared
   * `zPermissionRule` contract; a retired coworker is frozen
   * (`COWORKER_INACTIVE`). The change is event-sourced on the `coworkers`
   * audit stream like every other mutation.
   *
   * Added for the IPC composition root: hiring installs the role's default
   * envelope and nothing else in the public surface could edit it.
   */
  async setPermissions(
    id: CoworkerId,
    permissions: PermissionRule[]
  ): Promise<CoworkerRecord> {
    await this.#loaded
    const coworkerId = assertCoworkerId(id)
    if (!Array.isArray(permissions) || permissions.length > 128) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'permissions must be an array of at most 128 permission rules'
      )
    }
    const parsedRules = zPermissionRule.array().safeParse(permissions)
    if (!parsedRules.success) {
      throw new SelfImpulseError('INVALID_INPUT', 'invalid permission rules', {
        details: {
          issues: parsedRules.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message
          }))
        }
      })
    }
    return this.#enqueue(async () => {
      const record = this.#requireRecord(coworkerId)
      if (record.lifecycle === 'retired') {
        throw new SelfImpulseError(
          'COWORKER_INACTIVE',
          `coworker ${record.name} is retired and cannot be updated`,
          { details: { coworkerId, lifecycle: record.lifecycle } }
        )
      }
      const nowIso = new Date(this.#now()).toISOString()
      const updated: CoworkerRecord = {
        ...record,
        permissions: parsedRules.data.map((rule) => ({ ...rule })),
        updatedAt: nowIso
      }
      await this.#store.append(COWORKERS_STREAM, 'coworker_permissions_updated', {
        coworkerId,
        rules: parsedRules.data.length
      })
      await this.#mutateRecord(coworkerId, updated)
      return this.#cloneRecord(updated)
    })
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Pause an active coworker. Pausing is an employment action (the coworker
   * stops receiving work); the runtime `status` field is untouched.
   */
  async pause(id: CoworkerId): Promise<CoworkerRecord> {
    await this.#loaded
    const coworkerId = assertCoworkerId(id)
    return this.#enqueue(async () => {
      const record = this.#requireRecord(coworkerId)
      if (record.lifecycle !== 'active') {
        throw new SelfImpulseError(
          'CONFLICT',
          `only an active coworker can be paused (this one is ${record.lifecycle})`,
          { details: { coworkerId, lifecycle: record.lifecycle } }
        )
      }
      return this.#transition(coworkerId, 'active', 'paused')
    })
  }

  /** Resume a paused coworker. */
  async resume(id: CoworkerId): Promise<CoworkerRecord> {
    await this.#loaded
    const coworkerId = assertCoworkerId(id)
    return this.#enqueue(async () => {
      const record = this.#requireRecord(coworkerId)
      if (record.lifecycle !== 'paused') {
        throw new SelfImpulseError(
          'CONFLICT',
          `only a paused coworker can be resumed (this one is ${record.lifecycle})`,
          { details: { coworkerId, lifecycle: record.lifecycle } }
        )
      }
      return this.#transition(coworkerId, 'paused', 'active')
    })
  }

  /**
   * Retire a coworker: `active|paused → retiring → retired`.
   *
   * When the coworker still has open tasks (via the `OpenTaskCounter` port),
   * retirement first asks for a `retire_coworker` approval and parks the
   * coworker in `retiring`; the record comes back still retiring. A later
   * `retire` call completes the retirement once the tasks are closed and the
   * approval is approved; a rejected or cancelled approval reverts the
   * coworker to the lifecycle it came from. Calling `retire` again while the
   * approval is still pending is idempotent — it returns the retiring
   * record without creating a duplicate approval.
   */
  async retire(id: CoworkerId): Promise<CoworkerRecord> {
    await this.#loaded
    const coworkerId = assertCoworkerId(id)
    return this.#enqueue(async () => {
      const record = this.#requireRecord(coworkerId)
      const from = record.lifecycle
      if (from === 'retired') {
        throw new SelfImpulseError(
          'CONFLICT',
          `coworker ${record.name} is already retired`,
          { details: { coworkerId } }
        )
      }
      if (from !== 'active' && from !== 'paused' && from !== 'retiring') {
        throw new SelfImpulseError(
          'CONFLICT',
          `only active, paused or retiring coworkers can retire (this one is ${from})`,
          { details: { coworkerId, lifecycle: from } }
        )
      }

      if (from === 'retiring') {
        const approval = await this.#findRetireApproval(coworkerId)
        if (approval && (approval.status === 'pending' || approval.status === 'revision_requested')) {
          // Still waiting on the human — idempotent re-entry.
          return this.#cloneRecord(record)
        }
        if (approval && (approval.status === 'rejected' || approval.status === 'cancelled')) {
          const payload = this.#readRetirePayload(approval.payload)
          return this.#transition(coworkerId, 'retiring', payload.fromLifecycle)
        }
        const openCount = await this.#countOpenTasks(coworkerId)
        if (approval && approval.status === 'approved' && openCount > 0) {
          // Approved, but the work is not finished yet.
          return this.#cloneRecord(record)
        }
        if (!approval && openCount > 0) {
          await this.#createRetireApproval(coworkerId, openCount, 'active')
          return this.#cloneRecord(this.#requireRecord(coworkerId))
        }
        return this.#finishRetirement(coworkerId)
      }

      const openCount = await this.#countOpenTasks(coworkerId)
      if (openCount > 0) {
        const approval = await this.#createRetireApproval(coworkerId, openCount, from)
        await this.#store.append(COWORKERS_STREAM, 'coworker_retire_requested', {
          coworkerId,
          approvalId: approval.id,
          openTaskCount: openCount
        })
        return this.#transition(coworkerId, from, 'retiring')
      }
      return this.#finishRetirement(coworkerId)
    })
  }

  /** Complete a retirement already parked in `retiring`: retiring → retired. */
  async #finishRetirement(coworkerId: CoworkerId): Promise<CoworkerRecord> {
    const record = this.#requireRecord(coworkerId)
    if (record.lifecycle === 'retiring') {
      await this.#transition(coworkerId, 'retiring', 'retired')
      return this.#cloneRecord(this.#requireRecord(coworkerId))
    }
    await this.#transition(coworkerId, record.lifecycle, 'retiring')
    return this.#transition(coworkerId, 'retiring', 'retired')
  }

  /** Create the `retire_coworker` approval carrying the revert origin. */
  async #createRetireApproval(
    coworkerId: CoworkerId,
    openTaskCount: number,
    fromLifecycle: 'active' | 'paused'
  ): Promise<Approval> {
    return this.#approvals.create({
      type: 'retire_coworker',
      payload: { coworkerId, openTaskCount, fromLifecycle } satisfies RetirePayload,
      requestedBy: null,
      summary: `Retire ${this.#requireRecord(coworkerId).name} — ${openTaskCount} open task(s) must be closed or reassigned`.slice(
        0,
        MAX_SUMMARY_CHARS
      )
    })
  }

  /** The most recent `retire_coworker` approval for a coworker, if any. */
  async #findRetireApproval(coworkerId: CoworkerId): Promise<Approval | null> {
    const all = await this.#approvals.list(null)
    let found: Approval | null = null
    for (const approval of all) {
      if (approval.type !== 'retire_coworker') continue
      const payload = approval.payload as { coworkerId?: unknown } | null
      if (!payload || typeof payload !== 'object' || payload.coworkerId !== coworkerId) continue
      if (!found || approval.requestedAt >= found.requestedAt) found = approval
    }
    return found
  }

  #readRetirePayload(raw: unknown): RetirePayload {
    if (!raw || typeof raw !== 'object') {
      throw new SelfImpulseError('INTERNAL', 'retire approval payload is malformed')
    }
    const payload = raw as Partial<RetirePayload>
    if (payload.coworkerId === undefined || payload.fromLifecycle === undefined) {
      throw new SelfImpulseError('INTERNAL', 'retire approval payload is missing fields')
    }
    return {
      coworkerId: payload.coworkerId,
      openTaskCount: typeof payload.openTaskCount === 'number' ? payload.openTaskCount : 0,
      fromLifecycle: payload.fromLifecycle === 'paused' ? 'paused' : 'active'
    }
  }

  /**
   * Set the runtime status (`offline | idle | busy | waiting | blocked`) —
   * the presence signal, distinct from the employment lifecycle. Only active
   * and paused coworkers have a runtime status.
   */
  async setStatus(id: CoworkerId, status: CoworkerStatus): Promise<CoworkerRecord> {
    await this.#loaded
    const coworkerId = assertCoworkerId(id)
    if (!COWORKER_STATUSES.includes(status)) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `status must be one of ${COWORKER_STATUSES.join('|')} (got "${String(status)}")`,
        { details: { status: String(status) } }
      )
    }
    return this.#enqueue(async () => {
      const record = this.#requireRecord(coworkerId)
      if (record.lifecycle !== 'active' && record.lifecycle !== 'paused') {
        throw new SelfImpulseError(
          'COWORKER_INACTIVE',
          `coworker ${record.name} is ${record.lifecycle} and has no runtime status`,
          { details: { coworkerId, lifecycle: record.lifecycle } }
        )
      }
      const updated: CoworkerRecord = {
        ...record,
        status,
        updatedAt: new Date(this.#now()).toISOString()
      }
      await this.#store.append(COWORKERS_STREAM, 'coworker_status', {
        coworkerId,
        from: record.status,
        to: status
      })
      await this.#mutateRecord(coworkerId, updated)
      return this.#cloneRecord(updated)
    })
  }

  // ---------------------------------------------------------------------------
  // Accounting
  // ---------------------------------------------------------------------------

  /**
   * Record spend against the coworker's current-month counter. Accounting,
   * not enforcement — budgets with hold-then-recheck reservations live in
   * nomos. The first spend of a new UTC month resets the counter; the
   * month key is tracked from the spend events themselves, so a restart
   * mid-month keeps accumulating.
   */
  async recordSpend(id: CoworkerId, costMicros: number): Promise<void> {
    await this.#loaded
    const coworkerId = assertCoworkerId(id)
    if (typeof costMicros !== 'number' || !Number.isInteger(costMicros) || costMicros < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'costMicros must be a non-negative integer', {
        details: { costMicros: String(costMicros) }
      })
    }
    return this.#enqueue(async () => {
      const record = this.#requireRecord(coworkerId)
      if (record.lifecycle === 'retired') {
        throw new SelfImpulseError(
          'COWORKER_INACTIVE',
          `coworker ${record.name} is retired — no further spend can be recorded`,
          { details: { coworkerId } }
        )
      }
      await this.#hydrateSpendMonths()
      const monthKey = utcMonthKey(this.#now())
      const lastMonth = this.#spendMonths?.get(coworkerId)
      const resetMonth = lastMonth !== undefined && lastMonth !== monthKey
      const total = (resetMonth ? 0 : record.spentMonthMicros) + costMicros
      await this.#store.append(COWORKERS_STREAM, 'coworker_spend_recorded', {
        coworkerId,
        costMicros,
        monthKey,
        resetMonth,
        spentMonthMicros: total
      })
      const updated: CoworkerRecord = {
        ...record,
        spentMonthMicros: total,
        updatedAt: new Date(this.#now()).toISOString()
      }
      await this.#mutateRecord(coworkerId, updated)
      this.#spendMonths?.set(coworkerId, monthKey)
    })
  }

  /** Lazily rebuild the coworker → last-spend-month map from the event log. */
  async #hydrateSpendMonths(): Promise<void> {
    if (this.#spendMonths !== null) return
    const map = new Map<string, string>()
    const events = await this.#store.read(COWORKERS_STREAM)
    for (const event of events) {
      if (event.kind !== 'coworker_spend_recorded') continue
      const body = event.body as { coworkerId?: unknown; monthKey?: unknown }
      if (
        body &&
        typeof body === 'object' &&
        typeof body.coworkerId === 'string' &&
        typeof body.monthKey === 'string'
      ) {
        map.set(body.coworkerId, body.monthKey)
      }
    }
    this.#spendMonths = map
  }

  // ---------------------------------------------------------------------------
  // Org chart
  // ---------------------------------------------------------------------------

  /**
   * The full org-chart projection, synchronous over the loaded mirror:
   * level-order nodes with depth and direct-report counts, roots = coworkers
   * with no manager. Every lifecycle is included (retired coworkers stay in
   * the structure; the renderer dims them via the lifecycle field). Await
   * `ready()` before calling in a fresh process.
   */
  orgChart(): OrgChartView {
    return buildOrgChart(this.#sortedRecords())
  }

  /**
   * Validate a would-be `reportsTo` for an existing coworker, synchronous
   * over the loaded mirror. `{ ok: false, cycle: true }` when the new link
   * would close a reporting loop; `{ ok: false, cycle: false }` when the
   * coworker or the manager does not exist.
   */
  validateReportsChain(
    id: CoworkerId,
    newReportsTo: CoworkerId | null
  ): { ok: boolean; cycle: boolean } {
    if (!isId(id, 'cwk')) {
      throw new SelfImpulseError('INVALID_INPUT', 'id must be a cwk_-prefixed coworker id')
    }
    if (newReportsTo !== null && !isId(newReportsTo, 'cwk')) {
      throw new SelfImpulseError('INVALID_INPUT', 'newReportsTo must be null or a cwk_-prefixed id')
    }
    if (newReportsTo === null) return { ok: true, cycle: false }
    if (!this.#mirror.has(id)) return { ok: false, cycle: false }
    if (!this.#mirror.has(newReportsTo)) return { ok: false, cycle: false }
    if (wouldCreateCycle(this.#mirror, id, newReportsTo)) return { ok: false, cycle: true }
    return { ok: true, cycle: false }
  }

  // ---------------------------------------------------------------------------
  // internals
  // ---------------------------------------------------------------------------

  async #load(): Promise<void> {
    const state = await this.#state.read()
    this.#syncMirror(state)
  }

  #syncMirror(state: CoworkersFileState): void {
    this.#mirror.clear()
    for (const [coworkerId, record] of Object.entries(state.coworkers)) {
      this.#mirror.set(coworkerId, Object.freeze({ ...record }))
    }
  }

  /** Records in creation order (id as the tiebreak — ids are time-ordered). */
  #sortedRecords(): CoworkerRecord[] {
    return [...this.#mirror.values()].sort((a, b) =>
      a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1
    )
  }

  #requireRecord(coworkerId: CoworkerId): CoworkerRecord {
    const record = this.#mirror.get(coworkerId)
    if (!record) {
      throw new SelfImpulseError('COWORKER_NOT_FOUND', `no coworker ${coworkerId}`, {
        details: { coworkerId }
      })
    }
    return record
  }

  #cloneRecord(record: CoworkerRecord): CoworkerRecord {
    return structuredClone(record)
  }

  #namesInMirror(): string[] {
    return [...this.#mirror.values()].map((r) => r.name)
  }

  #namesInMirrorExcept(coworkerId: CoworkerId): string[] {
    return [...this.#mirror.values()].filter((r) => r.id !== coworkerId).map((r) => r.name)
  }

  #assertManagerValid(reportsTo: CoworkerId | null): void {
    if (reportsTo === null) return
    const manager = this.#mirror.get(reportsTo)
    if (!manager) {
      throw new SelfImpulseError('COWORKER_NOT_FOUND', `manager ${reportsTo} does not exist`, {
        details: { reportsTo }
      })
    }
    if (manager.lifecycle === 'retired') {
      throw new SelfImpulseError(
        'COWORKER_INACTIVE',
        `manager ${manager.name} is retired and cannot take reports`,
        { details: { reportsTo, managerName: manager.name } }
      )
    }
  }

  #assertKnownRole(role: string): Role {
    if (!isKnownRole(role)) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `unknown role "${String(role)}" (not in the role taxonomy)`,
        { details: { role: String(role) } }
      )
    }
    return role
  }

  #validateBackupModels(
    backupModels: CoworkerRecord['backupModels']
  ): CoworkerRecord['backupModels'] {
    if (!Array.isArray(backupModels)) {
      throw new SelfImpulseError('INVALID_INPUT', 'backupModels must be an array')
    }
    if (backupModels.length > 4) {
      throw new SelfImpulseError('INVALID_INPUT', 'at most 4 backup models are allowed')
    }
    return backupModels.map((entry) => ({
      provider: validateProvider(entry?.provider),
      model: validateModel(entry?.model)
    }))
  }

  /** Validate + normalize a hire input into the exact replayable payload. */
  #validateHireInput(input: HireInput): HireInput {
    if (!input || typeof input !== 'object') {
      throw new SelfImpulseError('INVALID_INPUT', 'hire input must be an object')
    }
    const name = normalizeName(input.name)
    const title = normalizeTitle(input.title)
    const role = this.#assertKnownRole(input.role)
    const reportsTo = input.reportsTo === null ? null : assertCoworkerId(input.reportsTo)
    const provider = validateProvider(input.provider)
    const model = validateModel(input.model)
    const instructions = validateInstructions(input.instructions)
    const glyph = validateGlyph(input.glyph)
    const accentHue = normalizeAccentHue(input.accentHue)
    if (typeof input.requiresApproval !== 'boolean') {
      throw new SelfImpulseError('INVALID_INPUT', 'requiresApproval must be a boolean')
    }
    return {
      name,
      role,
      title,
      reportsTo,
      provider,
      model,
      instructions,
      glyph,
      accentHue,
      requiresApproval: input.requiresApproval
    }
  }

  /**
   * One lifecycle transition: appends the `coworker_lifecycle` event, then
   * mirrors the new state. Runs on the mutation chain.
   */
  async #transition(
    coworkerId: CoworkerId,
    from: CoworkerLifecycle,
    to: CoworkerLifecycle
  ): Promise<CoworkerRecord> {
    assertLegalLifecycle(from, to)
    await this.#store.append(COWORKERS_STREAM, 'coworker_lifecycle', {
      coworkerId,
      from,
      to
    })
    return this.#mutateRecord(coworkerId, (record) => ({
      ...record,
      lifecycle: to,
      updatedAt: new Date(this.#now()).toISOString()
    }))
  }

  /** Mirror one updated record into state and the in-memory map. */
  async #mutateRecord(
    coworkerId: CoworkerId,
    recordOrFn: CoworkerRecord | ((current: CoworkerRecord) => CoworkerRecord)
  ): Promise<CoworkerRecord> {
    const next = await this.#state.mutate((current) => {
      const existing = current.coworkers[coworkerId]
      if (!existing) {
        throw new SelfImpulseError('COWORKER_NOT_FOUND', `no coworker ${coworkerId}`, {
          details: { coworkerId }
        })
      }
      const updated =
        typeof recordOrFn === 'function' ? recordOrFn(existing) : recordOrFn
      return { coworkers: { ...current.coworkers, [coworkerId]: updated } }
    })
    this.#syncMirror(next)
    return this.#cloneRecord(this.#requireRecord(coworkerId))
  }

  async #countOpenTasks(coworkerId: CoworkerId): Promise<number> {
    if (!this.#openTasks) return 0
    const count = await this.#openTasks.openTaskCount(coworkerId)
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) {
      throw new SelfImpulseError('INTERNAL', 'openTasks port returned an invalid count')
    }
    return Math.floor(count)
  }

  #enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(fn)
    this.#tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
}

/**
 * The provisioning handoff implemented by `@main/workspace`. The registry
 * never creates workspace trees itself; it hands the coworker's name and
 * instructions to the provisioner and stores the workspace id plus the
 * instruction-file manifest it gets back.
 */
export interface WorkspaceProvisioner {
  provision(input: {
    coworkerName: string
    instructions: string
  }): Promise<{ workspaceId: WorkspaceId; instructionFiles: InstructionFile[] }>
}
