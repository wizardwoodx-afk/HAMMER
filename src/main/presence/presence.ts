/**
 * SelfImpulse — presence: who is around, when, and who is on call.
 *
 * The presence registry tracks per-person availability for the whole
 * collaboration layer:
 *
 * - **State** — `online | away | busy | offline` with a free-form status
 *   message. State changes are events; heartbeats stamp `lastSeenAt`.
 * - **Auto-decay** — presence is a function of the clock, not just of the
 *   last write: an `online` person with no heartbeat for `awayAfterMs`
 *   decays to `away`, then to `offline` after `offlineAfterMs`; a `busy`
 *   person (explicit do-not-disturb) holds until `busyDecayMs`. All
 *   thresholds are constructor options, all arithmetic uses the injected
 *   clock — the registry is fully deterministic and tests never sleep.
 * - **Working hours** — a per-weekday window (`mon..sun`, `HH:MM`–`HH:MM`,
 *   overnight windows allowed) interpreted in the person's own IANA
 *   timezone. Availability requires being inside the window; people
 *   without a window for the day are outside working hours.
 * - **Out-of-office** — dated ranges (with a note); an active OOO range
 *   forces the effective state to `offline` regardless of decay.
 * - **On-call resolution** — `whoIsOnCall(teamId, ctx)` walks a candidate
 *   list (escalation targets, then members by role authority) and picks
 *   the first reachable person, honoring delegation: an unavailable
 *   candidate with an active delegate resolves *to the delegate*. The
 *   returned trace explains every skip and every hop — audit-friendly.
 *
 * Persistence: the standard durable-store model — a `presence.ndjson`
 * write-ahead log plus an atomic `presence.json` mirror healed on boot.
 */

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { SelfImpulseError } from '@shared/contracts'
import {
  deepClone,
  EventSourcedStore,
  storeFilesFor,
  validateOrThrow,
  type StoreOptions,
  type WalEvent
} from '../eventSourced/eventSourced'
import {
  assertValidTimezone,
  isValidTimezone,
  localWallClock,
  minutesInWindow,
  parseHhMm,
  type Weekday
} from './wallClock'

/** The typed events this registry emits after each committed mutation. */
export type PresenceEvent =
  | { type: 'presence.configured'; personId: string; at: string }
  | {
      type: 'presence.changed'
      personId: string
      from: PresenceStateName
      to: PresenceStateName
      at: string
    }
  | {
      type: 'presence.ooo-set'
      personId: string
      oooId: string
      from: string
      to: string
      at: string
    }

/** Sink for the typed event stream (the facade forwards it to IPC). */
export type PresenceEventSink = (event: PresenceEvent) => void

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

/** Presence states. */
export const PRESENCE_STATES = ['online', 'away', 'busy', 'offline'] as const
export type PresenceStateName = (typeof PRESENCE_STATES)[number]

/** A working-hours window for one weekday (`HH:MM` wall-clock). */
export interface WorkingWindow {
  start: string
  end: string
}

/** An out-of-office range with a note. */
export interface OooRange {
  id: string
  from: number
  to: number
  note: string
}

/** The stored per-person presence record. */
export interface PresenceRecord {
  personId: string
  /** The last explicitly set state (decay is computed, not stored). */
  state: PresenceStateName
  statusMessage: string
  lastSeenAt: number
  /** IANA timezone the working hours are interpreted in. */
  timezone: string
  /** mon..sun → window (null = not working that day). */
  workingHours: Record<Weekday, WorkingWindow | null>
  ooo: OooRange[]
  updatedAt: number
}

/** The mirror document shape. */
export interface PresenceState {
  presence: Record<string, PresenceRecord>
}

/** Decay defaults (overridable per registry for tests and deployments). */
export const PRESENCE_DEFAULTS = {
  /** No heartbeat for 5 minutes → away. */
  awayAfterMs: 5 * 60_000,
  /** No heartbeat for 30 minutes → offline. */
  offlineAfterMs: 30 * 60_000,
  /** Explicit `busy` holds for an hour before decaying to offline. */
  busyDecayMs: 60 * 60_000
} as const

/** The effective, clock-resolved view of one person's presence. */
export interface PresenceSnapshot {
  personId: string
  /** The stored state before decay. */
  baseState: PresenceStateName
  /** The state after decay + OOO are applied — what everyone else sees. */
  state: PresenceStateName
  statusMessage: string
  lastSeenAt: number
  timezone: string
  /** True when an OOO range covers `now`. */
  oooActive: boolean
  oooNote: string | null
  /** True when the current wall clock is inside the person's window. */
  withinWorkingHours: boolean
  /** Minutes since the person's last heartbeat (>= 0). */
  staleForMs: number
  /** True when reachable: not offline, not OOO, inside working hours. */
  available: boolean
}

/** One on-call candidate, with its source and authority. */
export interface OnCallCandidate {
  personId: string
  /** Where the candidate came from (escalation list or team role). */
  source: 'escalation' | 'owner' | 'admin' | 'member' | 'guest'
}

/** The ports consumed by `whoIsOnCall` (the org directory and delegation). */
export interface OnCallContext {
  /** The ordered candidate list for a team (escalation-first). */
  candidates(teamId: string): Promise<OnCallCandidate[]>
  /** The active delegate for a person at an instant, or null. */
  delegateFor(personId: string, at: number): Promise<string | null>
}

/** One auditable step of the on-call resolution walk. */
export interface OnCallTraceStep {
  personId: string
  source: OnCallCandidate['source']
  state: PresenceStateName | 'delegated'
  outcome:
    | 'selected'
    | 'delegated'
    | 'skipped-unavailable'
    | 'skipped-no-delegate'
    | 'skipped-off-working-hours'
  detail: string
}

/** The result of an on-call resolution. */
export interface OnCallResolution {
  teamId: string
  /** The chosen person, or null when nobody is reachable. */
  personId: string | null
  /** How the person was reached. */
  via:
    | 'escalation-presence'
    | 'escalation-delegation'
    | 'member-presence'
    | 'member-delegation'
    | 'none'
  at: number
  trace: OnCallTraceStep[]
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export const zPresenceStateName = z.enum(PRESENCE_STATES)
export const zWeekday = z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'])

export const zWorkingWindow = z
  .object({ start: z.string(), end: z.string() })
  .refine((w) => parseHhMm(w.start) !== null && parseHhMm(w.end) !== null, {
    message: 'working window must be HH:MM times'
  })
  .refine((w) => parseHhMm(w.start) !== parseHhMm(w.end), {
    message: 'working window must not be empty'
  })

export const zOooRange = z
  .object({
    id: z.string().min(1),
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
    note: z.string().max(200)
  })
  .refine((r) => r.to > r.from, { message: 'OOO range end must be after start' })

export const zWorkingHoursMap = z.record(zWeekday, zWorkingWindow.nullable())

export const zPresenceRecord = z.object({
  personId: z.string().min(1),
  state: zPresenceStateName,
  statusMessage: z.string().max(200),
  lastSeenAt: z.number().int().nonnegative(),
  timezone: z.string().min(1).max(64),
  workingHours: zWorkingHoursMap,
  ooo: z.array(zOooRange),
  updatedAt: z.number().int().nonnegative()
})

export const zPresenceState = z.object({
  presence: z.record(z.string(), zPresenceRecord)
})

const zOooInput = z
  .object({
    id: z.string().default(''),
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
    note: z.string().max(200)
  })
  .refine((r) => r.to > r.from, { message: 'OOO range end must be after start' })

const zConfigureInput = z.object({
  state: zPresenceStateName.optional(),
  statusMessage: z.string().max(200).optional(),
  timezone: z.string().min(1).max(64).optional(),
  workingHours: z.partialRecord(zWeekday, zWorkingWindow.nullable()).optional(),
  addOoo: zOooInput.optional(),
  removeOooId: z.string().min(1).optional()
})

const zPresenceUpsertEvent = z.object({
  presence: zPresenceRecord,
  at: z.number().int().nonnegative()
})

// ---------------------------------------------------------------------------
// PresenceRegistry
// ---------------------------------------------------------------------------

/**
 * The presence registry: per-person state, heartbeat auto-decay, working
 * hours per weekday per timezone, OOO ranges, and on-call resolution that
 * combines presence with delegation.
 */
export class PresenceRegistry extends EventSourcedStore<PresenceState> {
  readonly #now: () => number
  readonly #id: () => string
  readonly #emit: PresenceEventSink | undefined
  readonly #awayAfterMs: number
  readonly #offlineAfterMs: number
  readonly #busyDecayMs: number
  /** Serializes whole read-modify-commit mutations within this instance. */
  #tail: Promise<unknown> = Promise.resolve()

  constructor(
    opts: StoreOptions & {
      awayAfterMs?: number
      offlineAfterMs?: number
      busyDecayMs?: number
      emit?: PresenceEventSink
    }
  ) {
    const files = storeFilesFor(opts.dir, 'presence')
    super({
      logPath: files.logPath,
      snapshotPath: files.snapshotPath,
      fallback: emptyPresenceState,
      validateSnapshot: validatePresenceState,
      now: opts.now ?? Date.now
    })
    this.#now = opts.now ?? Date.now
    this.#id = opts.id ?? randomUUID
    this.#emit = opts.emit
    this.#awayAfterMs = requirePositive(opts.awayAfterMs ?? PRESENCE_DEFAULTS.awayAfterMs, 'awayAfterMs')
    this.#offlineAfterMs = requirePositive(
      opts.offlineAfterMs ?? PRESENCE_DEFAULTS.offlineAfterMs,
      'offlineAfterMs'
    )
    this.#busyDecayMs = requirePositive(opts.busyDecayMs ?? PRESENCE_DEFAULTS.busyDecayMs, 'busyDecayMs')
    if (this.#awayAfterMs > this.#offlineAfterMs) {
      throw new SelfImpulseError('INVALID_INPUT', 'presence: awayAfterMs must be <= offlineAfterMs')
    }
  }

  protected get storeName(): string {
    return 'presence'
  }

  /**
   * Create or reconfigure a person's presence record. Idempotent bootstrap:
   * calling `configure` for a person with no record creates one
   * (`offline`, `lastSeenAt: now`); with an existing record it applies the
   * patch (working hours merge per weekday). Emits `presence.configured` on
   * create and `presence.changed` when the state moves.
   */
  async configure(
    personId: string,
    patch?: {
      state?: PresenceStateName
      statusMessage?: string
      timezone?: string
      workingHours?: Partial<Record<Weekday, WorkingWindow | null>>
      addOoo?: OooRange
      removeOooId?: string
    }
  ): Promise<PresenceRecord> {
    return this.#serial(() => this.#configure(personId, patch))
  }

  async #configure(
    personId: string,
    patch?: {
      state?: PresenceStateName
      statusMessage?: string
      timezone?: string
      workingHours?: Partial<Record<Weekday, WorkingWindow | null>>
      addOoo?: OooRange
      removeOooId?: string
    }
  ): Promise<PresenceRecord> {
    if (typeof personId !== 'string' || personId.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'presence: personId is required')
    }
    const valid = patch === undefined ? {} : validateOrThrow(zConfigureInput, patch, 'presence patch')
    const now = this.#now()
    const state = await this.snapshotState()
    const existing = state.presence[personId]
    if (valid.timezone !== undefined) {
      assertValidTimezone(valid.timezone)
    }
    let record: PresenceRecord
    if (existing === undefined) {
      record = {
        personId,
        state: valid.state ?? 'offline',
        statusMessage: valid.statusMessage ?? '',
        lastSeenAt: now,
        timezone: valid.timezone ?? 'UTC',
        workingHours: { ...emptyWorkingHours(), ...(valid.workingHours ?? {}) },
        ooo: [],
        updatedAt: now
      }
    } else {
      const mergedHours = { ...existing.workingHours, ...(valid.workingHours ?? {}) }
      record = {
        ...existing,
        ...(valid.state !== undefined ? { state: valid.state } : {}),
        ...(valid.statusMessage !== undefined ? { statusMessage: valid.statusMessage } : {}),
        ...(valid.timezone !== undefined ? { timezone: valid.timezone } : {}),
        ...(valid.workingHours !== undefined ? { workingHours: mergedHours } : {}),
        updatedAt: now
      }
    }
    let oooAdded: OooRange | null = null
    if (valid.addOoo !== undefined) {
      const withId = valid.addOoo.id === '' ? { ...valid.addOoo, id: this.#id() } : valid.addOoo
      if (record.ooo.some((r) => r.id === withId.id)) {
        throw new SelfImpulseError('CONFLICT', `presence: OOO range ${withId.id} already exists`)
      }
      oooAdded = withId
      record = { ...record, ooo: [...record.ooo, withId].sort(byRange) }
    }
    if (valid.removeOooId !== undefined) {
      record = {
        ...record,
        ooo: record.ooo.filter((r) => r.id !== valid.removeOooId)
      }
    }
    validateOrThrow(zPresenceRecord, record, 'presence record')
    if (existing === undefined) {
      await this.commit('presence.configured', { presence: record, at: now })
      this.#emitEvent({ type: 'presence.configured', personId, at: iso(now) })
    } else {
      await this.commit('presence.updated', { personId, presence: record, at: now })
    }
    // Typed events ride after the durable commit (store rule).
    if (oooAdded !== null) {
      this.#emitEvent({
        type: 'presence.ooo-set',
        personId,
        oooId: oooAdded.id,
        from: iso(oooAdded.from),
        to: iso(oooAdded.to),
        at: iso(now)
      })
    }
    if (existing !== undefined && existing.state !== record.state) {
      this.#emitEvent({
        type: 'presence.changed',
        personId,
        from: existing.state,
        to: record.state,
        at: iso(now)
      })
    }
    return deepClone(record)
  }

  /**
   * Explicitly set a person's state (busy / online / away / offline).
   * Requires an existing record. Emits `presence.changed`.
   */
  async setState(personId: string, next: PresenceStateName): Promise<PresenceSnapshot> {
    return this.#serial(() => this.#setState(personId, next))
  }

  async #setState(personId: string, next: PresenceStateName): Promise<PresenceSnapshot> {
    const existing = await this.#record(personId)
    const now = this.#now()
    if (existing.state === next) {
      return this.snapshot(personId)
    }
    const record: PresenceRecord = { ...existing, state: next, lastSeenAt: now, updatedAt: now }
    validateOrThrow(zPresenceRecord, record, 'presence record')
    await this.commit('presence.state-changed', { personId, presence: record, at: now })
    this.#emitEvent({
      type: 'presence.changed',
      personId,
      from: existing.state,
      to: next,
      at: iso(now)
    })
    return this.snapshot(personId)
  }

  /**
   * Heartbeat: stamp `lastSeenAt` and return to `online` when the previous
   * state had decayed away. A `busy` heartbeat stays `busy` — busy is
   * explicit, not decayed away by activity.
   */
  async heartbeat(personId: string): Promise<PresenceSnapshot> {
    return this.#serial(() => this.#heartbeat(personId))
  }

  async #heartbeat(personId: string): Promise<PresenceSnapshot> {
    const existing = await this.#record(personId)
    const now = this.#now()
    const next: PresenceStateName = existing.state === 'busy' ? 'busy' : 'online'
    if (existing.state === next && now - existing.lastSeenAt < 1) {
      return this.snapshot(personId)
    }
    const record: PresenceRecord = { ...existing, state: next, lastSeenAt: now, updatedAt: now }
    validateOrThrow(zPresenceRecord, record, 'presence record')
    await this.commit('presence.heartbeat', { personId, presence: record, at: now })
    if (existing.state !== next) {
      this.#emitEvent({
        type: 'presence.changed',
        personId,
        from: existing.state,
        to: next,
        at: iso(now)
      })
    }
    return this.snapshot(personId)
  }

  /**
   * The clock-resolved presence of one person: decay, OOO and working
   * hours applied. This is what every consumer sees — the stored state is
   * just the input.
   */
  async snapshot(personId: string, at?: number): Promise<PresenceSnapshot> {
    const now = at ?? this.#now()
    const state = await this.snapshotState()
    const record = state.presence[personId]
    if (record === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `presence: no presence record for ${personId}`)
    }
    return resolveSnapshot(record, now, {
      awayAfterMs: this.#awayAfterMs,
      offlineAfterMs: this.#offlineAfterMs,
      busyDecayMs: this.#busyDecayMs
    })
  }

  /**
   * Is the person reachable right now — not offline, not OOO, and inside
   * their working hours?
   */
  async isAvailable(personId: string, at?: number): Promise<boolean> {
    return (await this.snapshot(personId, at)).available
  }

  /** The effective state of one person (decay + OOO applied). */
  async effectiveState(personId: string, at?: number): Promise<PresenceStateName> {
    return (await this.snapshot(personId, at)).state
  }

  /** Effective snapshots for every record (diagnostics / roster views). */
  async snapshots(): Promise<PresenceSnapshot[]> {
    const state = await this.snapshotState()
    const now = this.#now()
    return Object.values(state.presence)
      .sort((a, b) => a.personId.localeCompare(b.personId))
      .map((record) =>
        resolveSnapshot(record, now, {
          awayAfterMs: this.#awayAfterMs,
          offlineAfterMs: this.#offlineAfterMs,
          busyDecayMs: this.#busyDecayMs
        })
      )
  }

  /** The stored record (pre-decay view), or null. */
  async get(personId: string): Promise<PresenceRecord | null> {
    const state = await this.snapshotState()
    const record = state.presence[personId] ?? null
    return record === null ? null : deepClone(record)
  }

  /**
   * Who is on call for a team: walk the ordered candidates and pick the
   * first reachable person; an unreachable candidate with an active
   * delegate resolves *to the delegate*. The trace explains every step —
   * audit-friendly by construction.
   */
  async whoIsOnCall(teamId: string, ctx: OnCallContext, at?: number): Promise<OnCallResolution> {
    if (typeof teamId !== 'string' || teamId.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'presence: teamId is required')
    }
    const now = at ?? this.#now()
    const candidates = await ctx.candidates(teamId)
    const trace: OnCallTraceStep[] = []
    for (const candidate of candidates) {
      let snap: PresenceSnapshot
      try {
        snap = await this.snapshot(candidate.personId, now)
      } catch {
        trace.push({
          personId: candidate.personId,
          source: candidate.source,
          state: 'offline',
          outcome: 'skipped-unavailable',
          detail: 'no presence record'
        })
        continue
      }
      if (snap.oooActive || snap.state === 'offline') {
        const delegateId = await ctx.delegateFor(candidate.personId, now)
        if (delegateId === null || delegateId === candidate.personId) {
          trace.push({
            personId: candidate.personId,
            source: candidate.source,
            state: snap.state,
            outcome: 'skipped-no-delegate',
            detail: snap.oooActive ? `OOO: ${snap.oooNote ?? ''}`.trim() : 'offline / decayed'
          })
          continue
        }
        let delegateSnap: PresenceSnapshot
        try {
          delegateSnap = await this.snapshot(delegateId, now)
        } catch {
          trace.push({
            personId: candidate.personId,
            source: candidate.source,
            state: 'delegated',
            outcome: 'skipped-no-delegate',
            detail: `delegate ${delegateId} has no presence record`
          })
          continue
        }
        if (delegateSnap.available) {
          trace.push({
            personId: candidate.personId,
            source: candidate.source,
            state: 'delegated',
            outcome: 'delegated',
            detail: `unavailable (${snap.oooActive ? 'OOO' : snap.state}) → delegate ${delegateId}`
          })
          trace.push({
            personId: delegateId,
            source: candidate.source,
            state: delegateSnap.state,
            outcome: 'selected',
            detail: 'selected as delegate'
          })
          return {
            teamId,
            personId: delegateId,
            via: candidate.source === 'escalation' ? 'escalation-delegation' : 'member-delegation',
            at: now,
            trace
          }
        }
        trace.push({
          personId: candidate.personId,
          source: candidate.source,
          state: 'delegated',
          outcome: 'skipped-no-delegate',
          detail: `delegate ${delegateId} unavailable (${delegateSnap.state})`
        })
        continue
      }
      if (!snap.withinWorkingHours) {
        trace.push({
          personId: candidate.personId,
          source: candidate.source,
          state: snap.state,
          outcome: 'skipped-off-working-hours',
          detail: `outside working hours (${snap.state})`
        })
        continue
      }
      trace.push({
        personId: candidate.personId,
        source: candidate.source,
        state: snap.state,
        outcome: 'selected',
        detail: 'reachable'
      })
      return {
        teamId,
        personId: candidate.personId,
        via: candidate.source === 'escalation' ? 'escalation-presence' : 'member-presence',
        at: now,
        trace
      }
    }
    return { teamId, personId: null, via: 'none', at: now, trace }
  }

  // ─────────────────────────────────────────────────────────────────────
  // Internals
  // ─────────────────────────────────────────────────────────────────────

  /** Run one whole read-modify-commit mutation after the previous one. */
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(fn, fn)
    this.#tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  async #record(personId: string): Promise<PresenceRecord> {
    const state = await this.snapshotState()
    const record = state.presence[personId]
    if (record === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `presence: no presence record for ${personId}`)
    }
    return record
  }

  #emitEvent(event: PresenceEvent): void {
    if (this.#emit !== undefined) this.#emit(event)
  }

  protected applyEvent(state: PresenceState, event: WalEvent): PresenceState {
    switch (event.kind) {
      case 'presence.configured': {
        const body = parseEvent(zPresenceUpsertEvent, event, 'presence.configured')
        return {
          presence: { ...state.presence, [body.presence.personId]: body.presence }
        }
      }
      case 'presence.updated':
      case 'presence.state-changed':
      case 'presence.heartbeat': {
        const body = parseEvent(zPresenceUpsertEvent, event, event.kind)
        if (state.presence[body.presence.personId] === undefined) {
          throw corrupt(`${event.kind} for unknown person ${body.presence.personId}`)
        }
        return {
          presence: { ...state.presence, [body.presence.personId]: body.presence }
        }
      }
      default:
        throw new SelfImpulseError('STORAGE_CORRUPT', `presence: unknown event kind ${event.kind}`)
    }
  }
}

/** The real empty state: no presence records. */
export function emptyPresenceState(): PresenceState {
  return { presence: {} }
}

/** Validate a mirror document read from disk (throws on drift). */
export function validatePresenceState(raw: unknown): PresenceState {
  const parsed = zPresenceState.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'presence state file failed validation', {
      details: { issues: parsed.error.issues.map((i) => i.message) }
    })
  }
  return parsed.data as PresenceState
}

/** A full week of no working hours (the default: not working). */
export function emptyWorkingHours(): Record<Weekday, WorkingWindow | null> {
  return { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null }
}

/**
 * Pure decay + OOO + working-hours resolution. Exported so tests and
 * callers can compute expected snapshots without touching the store.
 */
export function resolveSnapshot(
  record: PresenceRecord,
  at: number,
  thresholds: { awayAfterMs: number; offlineAfterMs: number; busyDecayMs: number }
): PresenceSnapshot {
  const staleForMs = Math.max(0, at - record.lastSeenAt)
  const ooo = record.ooo.find((r) => at >= r.from && at < r.to) ?? null
  let state = record.state
  if (ooo !== null) {
    state = 'offline'
  } else if (record.state === 'online') {
    if (staleForMs >= thresholds.offlineAfterMs) state = 'offline'
    else if (staleForMs >= thresholds.awayAfterMs) state = 'away'
  } else if (record.state === 'busy') {
    if (staleForMs >= thresholds.busyDecayMs) state = 'offline'
  } else if (record.state === 'away') {
    if (staleForMs >= thresholds.offlineAfterMs) state = 'offline'
  }
  const wall = localWallClock(at, record.timezone)
  const window = record.workingHours[wall.weekday]
  const withinWorkingHours =
    window !== null &&
    window !== undefined &&
    minutesInWindow(wall.minutes, {
      start: parseHhMm(window.start) as number,
      end: parseHhMm(window.end) as number
    })
  const available = state !== 'offline' && ooo === null && withinWorkingHours
  return {
    personId: record.personId,
    baseState: record.state,
    state,
    statusMessage: record.statusMessage,
    lastSeenAt: record.lastSeenAt,
    timezone: record.timezone,
    oooActive: ooo !== null,
    oooNote: ooo?.note ?? null,
    withinWorkingHours,
    staleForMs,
    available
  }
}

// ---------------------------------------------------------------------------
// Event helpers
// ---------------------------------------------------------------------------

function parseEvent<T>(
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } },
  event: WalEvent,
  kind: string
): T {
  const parsed = schema.safeParse(event.body)
  if (!parsed.success) {
    throw new SelfImpulseError(
      'STORAGE_CORRUPT',
      `presence: malformed ${kind} event at seq ${event.seq}`
    )
  }
  return parsed.data
}

function corrupt(message: string): SelfImpulseError {
  return new SelfImpulseError('STORAGE_CORRUPT', `presence: ${message}`)
}

function requirePositive(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', `presence: ${label} must be a positive number`)
  }
  return value
}

function byRange(a: OooRange, b: OooRange): number {
  return a.from - b.from || a.id.localeCompare(b.id)
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}
