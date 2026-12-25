/**
 * SelfImpulse — standups: the written daily sync for humans and coworkers.
 *
 * A standup is a *scheduled collection window*, not a meeting: each team
 * configures when the round opens (a cron-like spec, interpreted in the
 * team's timezone), how long the window stays open, which questions are
 * asked, and the quiet hours that gate nudges. A scheduler tick (driven by
 * the injected clock — no timers inside the store) opens a run per team,
 * members answer asynchronously, and the digest assembles deterministically
 * once the window closes.
 *
 * - **Spec** — `[DAYS ]HH:MM` where DAYS is `daily`, `weekdays` or a
 *   comma list (`mon,wed,fri`); e.g. `weekdays 09:15`. Parsed and validated
 *   by `parseStandupSpec`; occurrences resolve through the `Intl`
 *   wall-clock projection (DST-aware, deterministic).
 * - **Responses** — one per person, from humans *and* coworkers
 *   (`answers: string[]`, one per question); resubmitting while the
 *   window is open edits in place; after the window closes it is
 *   `ROUTINE_WINDOW_CLOSED`.
 * - **Digest** — `buildSummary` assembles a deterministic markdown digest
 *   (sections per question, respondents sorted by person id) plus its
 *   sha256, and extracts action items from checkbox syntax
 *   (`- [ ]` open, `- [x]` done) into task items owned by the responder.
 * - **Nudges** — `nudges(runId)` computes who has not answered, holding
 *   everything back while the team's quiet hours are active;
 *   `sendNudges` records and emits the nudge batch.
 *
 * Persistence: a `standups.ndjson` write-ahead log plus an atomic
 * `standups.json` mirror healed on boot.
 */

import { createHash, randomUUID } from 'node:crypto'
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
  localWallClock,
  minutesInWindow,
  parseHhMm,
  WEEKDAYS,
  type Weekday
} from './wallClock'

/** The typed events this store emits after each committed mutation. */
export type StandupEvent =
  | { type: 'standup.configured'; teamId: string; spec: string; at: string }
  | {
      type: 'standup.opened'
      teamId: string
      runId: string
      opensAt: string
      closesAt: string
      at: string
    }
  | { type: 'standup.response.recorded'; teamId: string; runId: string; personId: string; at: string }
  | { type: 'standup.summary.ready'; teamId: string; runId: string; digestSha256: string; at: string }
  | { type: 'standup.nudged'; teamId: string; runId: string; personIds: string[]; at: string }

/** Sink for the typed event stream (the facade forwards it to IPC). */
export type StandupEventSink = (event: StandupEvent) => void

// ---------------------------------------------------------------------------
// Spec parsing + occurrence resolution
// ---------------------------------------------------------------------------

/** The parsed standup spec: which weekdays, at which local time. */
export interface StandupSpec {
  /** Original spec string. */
  raw: string
  /** Weekdays the standup runs, ISO order, deduplicated. */
  days: Weekday[]
  /** Local minutes since midnight (0..1439). */
  minutes: number
}

/**
 * Parse a cron-like standup spec: `[DAYS ]HH:MM`.
 *
 * - `09:30` — daily at 09:30 local;
 * - `weekdays 09:30` — Monday..Friday;
 * - `mon,wed,fri 10:00` — explicit weekday list.
 *
 * Throws `INVALID_INPUT` for anything else. Pure and exported for tests.
 */
export function parseStandupSpec(spec: string): StandupSpec {
  if (typeof spec !== 'string' || spec.trim().length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'standups: spec must be a non-empty string')
  }
  const text = spec.trim().toLowerCase().replace(/\s+/g, ' ')
  const parts = text.split(' ')
  let daysPart = 'daily'
  const timePart = parts[parts.length - 1]
  if (parts.length > 1) {
    daysPart = parts.slice(0, -1).join(' ')
  }
  let days: Weekday[]
  if (daysPart === 'daily') {
    days = [...WEEKDAYS]
  } else if (daysPart === 'weekdays') {
    days = ['mon', 'tue', 'wed', 'thu', 'fri']
  } else {
    const seen = new Set<Weekday>()
    for (const token of daysPart.split(',')) {
      const day = token.trim() as Weekday
      if (!(WEEKDAYS as readonly string[]).includes(day)) {
        throw new SelfImpulseError(
          'INVALID_INPUT',
          `standups: unknown weekday ${token} in spec "${spec}"`
        )
      }
      seen.add(day)
    }
    days = WEEKDAYS.filter((d) => seen.has(d))
    if (days.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', `standups: spec "${spec}" selects no days`)
    }
  }
  const minutes = parseHhMm(timePart)
  if (minutes === null) {
    throw new SelfImpulseError('INVALID_INPUT', `standups: spec "${spec}" has an invalid HH:MM time`)
  }
  return { raw: spec.trim(), days, minutes }
}

/** True when the spec has an occurrence at or before `atMs` (i.e. ever ran). */
export function hasOccurrenceAtOrBefore(spec: StandupSpec, atMs: number, timeZone: string): boolean {
  return occurrenceAtOrBefore(spec, atMs, timeZone) !== null
}

/**
 * The latest occurrence at or before `atMs`, in `timeZone` — the run a
 * scheduler tick should have open. Returns null when the instant precedes
 * the first possible occurrence. DST-aware through the `Intl` wall clock.
 */
export function occurrenceAtOrBefore(spec: StandupSpec, atMs: number, timeZone: string): number | null {
  const allowed = new Set<Weekday>(spec.days)
  let probe = atMs
  for (let back = 0; back < 8; back++) {
    const candidate = occurrenceOnLocalDay(probe, spec.minutes, timeZone)
    if (candidate !== null && candidate <= atMs) {
      const wall = localWallClock(candidate, timeZone)
      if (allowed.has(wall.weekday)) return candidate
    }
    if (back === 7) break
    probe = stepLocalDayBack(probe, timeZone)
  }
  return null
}

/** The UTC instant of `minutes` on the local date of `probe` (DST-refined). */
function occurrenceOnLocalDay(probe: number, minutes: number, timeZone: string): number | null {
  const wall = localWallClock(probe, timeZone)
  let candidate = probe - (wall.minutes - minutes) * 60_000
  for (let refine = 0; refine < 3; refine++) {
    const w = localWallClock(candidate, timeZone)
    const deltaMinutes = minutes - w.minutes
    if (deltaMinutes === 0) return candidate
    candidate += deltaMinutes * 60_000
  }
  return candidate
}

/** Step back exactly one local calendar day from any timestamp. */
function stepLocalDayBack(ts: number, timeZone: string): number {
  const before = localWallClock(ts - 24 * 60 * 60_000, timeZone)
  const current = localWallClock(ts, timeZone)
  if (before.dateKey === current.dateKey) {
    // A 24h step landed on the same local date (DST spring-forward edge);
    // one more hour guarantees a full calendar day back.
    return ts - 25 * 60 * 60_000
  }
  return ts - 24 * 60 * 60_000
}

/** Checkbox-syntax action item extracted from an answer. */
export interface ActionItemMatch {
  text: string
  done: boolean
}

/**
 * Extract checkbox-syntax action items from markdown text:
 * `- [ ] ship the digest` (open) and `- [x] ship the digest` (done).
 * One item per matching list line, in order. Pure, exported for tests.
 */
export function extractActionItems(text: string): ActionItemMatch[] {
  const re = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\][ \t]+(.+)$/gm
  const out: ActionItemMatch[] = []
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    out.push({ text: match[2].trim(), done: match[1].toLowerCase() === 'x' })
  }
  return out
}

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

/** The default question set (configurable per team). */
export const DEFAULT_STANDUP_QUESTIONS = [
  'What did you work on yesterday?',
  'What are you working on today?',
  'Any blockers?'
] as const

/** Field limits. */
export const STANDUP_LIMITS = {
  questionMax: 200,
  questionsMax: 8,
  answerMax: 4000,
  reasonMax: 300,
  windowMinMs: 60_000,
  windowMaxMs: 30 * 24 * 60 * 60_000
} as const

/** A team's standup configuration. */
export interface StandupConfigRecord {
  teamId: string
  /** Cron-like spec, e.g. `weekdays 09:15`. */
  spec: string
  timezone: string
  questions: string[]
  /** How long the collection window stays open. */
  windowMs: number
  /** Quiet hours gate nudges; interpreted in `timezone`. */
  quietHours: { start: string; end: string } | null
  active: boolean
  createdAt: number
  updatedAt: number
}

/** One person's response inside a run. */
export interface StandupResponseRecord {
  personId: string
  /** One answer per configured question, in question order. */
  answers: string[]
  submittedAt: number
  editedAt: number | null
}

/** An action item extracted from a response (checkbox syntax). */
export interface TaskItem {
  id: string
  text: string
  ownerPersonId: string
  done: boolean
  /** Which answer (index into questions) the item came from. */
  answerIndex: number
}

/** The assembled digest of one run. */
export interface StandupSummary {
  runId: string
  teamId: string
  builtAt: number
  /** Per question: who answered what (respondents sorted by person id). */
  sections: Array<{ question: string; responses: Array<{ personId: string; body: string }> }>
  actionItems: TaskItem[]
  /** Respondents, sorted. */
  participants: string[]
  /** Active members who did not answer, sorted. */
  absentees: string[]
  /** Deterministic markdown digest. */
  digest: string
  digestSha256: string
}

/** One scheduled standup round (a collection window). */
export interface StandupRunRecord {
  id: string
  teamId: string
  /** Local calendar date of the occurrence, `YYYY-MM-DD`. */
  dateKey: string
  opensAt: number
  closesAt: number
  responses: Record<string, StandupResponseRecord>
  summary: StandupSummary | null
  /** People nudged for this run (each nudge appends a timestamp). */
  nudged: Array<{ personId: string; at: number }>
}

/** The mirror document shape. */
export interface StandupsState {
  configs: Record<string, StandupConfigRecord>
  runs: Record<string, StandupRunRecord>
}

/** The roster port: a team's active members (humans and coworkers). */
export interface StandupRosterPort {
  activeMembers(teamId: string): Promise<string[]>
}

/** A nudge computation result. */
export interface NudgeReport {
  runId: string
  /** Unanswered people a nudge should reach now. */
  due: string[]
  /** Unanswered people held back by quiet hours. */
  deferred: string[]
  /** True when the team is inside its quiet-hours window right now. */
  quiet: boolean
  at: number
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const zHhMm = z.string().refine((v) => parseHhMm(v) !== null, { message: 'must be HH:MM' })

export const zStandupConfig = z.object({
  teamId: z.string().min(1),
  spec: z.string().min(3).max(60),
  timezone: z.string().min(1).max(64),
  questions: z
    .array(z.string().min(1).max(STANDUP_LIMITS.questionMax))
    .min(1)
    .max(STANDUP_LIMITS.questionsMax),
  windowMs: z
    .number()
    .int()
    .min(STANDUP_LIMITS.windowMinMs)
    .max(STANDUP_LIMITS.windowMaxMs),
  quietHours: z.object({ start: zHhMm, end: zHhMm }).nullable(),
  active: z.boolean(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative()
})

export const zStandupResponse = z.object({
  personId: z.string().min(1),
  answers: z.array(z.string().max(STANDUP_LIMITS.answerMax)),
  submittedAt: z.number().int().nonnegative(),
  editedAt: z.number().int().nonnegative().nullable()
})

export const zTaskItem = z.object({
  id: z.string().min(1),
  text: z.string().min(1).max(300),
  ownerPersonId: z.string().min(1),
  done: z.boolean(),
  answerIndex: z.number().int().nonnegative()
})

export const zStandupSummary = z.object({
  runId: z.string().min(1),
  teamId: z.string().min(1),
  builtAt: z.number().int().nonnegative(),
  sections: z.array(
    z.object({
      question: z.string(),
      responses: z.array(z.object({ personId: z.string(), body: z.string() }))
    })
  ),
  actionItems: z.array(zTaskItem),
  participants: z.array(z.string()),
  absentees: z.array(z.string()),
  digest: z.string(),
  digestSha256: z.string()
})

export const zStandupRun = z.object({
  id: z.string().min(1),
  teamId: z.string().min(1),
  dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  opensAt: z.number().int().nonnegative(),
  closesAt: z.number().int().nonnegative(),
  responses: z.record(z.string(), zStandupResponse),
  summary: zStandupSummary.nullable(),
  nudged: z.array(z.object({ personId: z.string().min(1), at: z.number().int().nonnegative() }))
})

export const zStandupsState = z.object({
  configs: z.record(z.string(), zStandupConfig),
  runs: z.record(z.string(), zStandupRun)
})

const zConfigureInput = z.object({
  spec: z.string().min(3).max(60),
  timezone: z.string().min(1).max(64).optional(),
  questions: z
    .array(z.string().trim().min(1).max(STANDUP_LIMITS.questionMax))
    .min(1)
    .max(STANDUP_LIMITS.questionsMax)
    .optional(),
  windowMs: z
    .number()
    .int()
    .min(STANDUP_LIMITS.windowMinMs)
    .max(STANDUP_LIMITS.windowMaxMs)
    .optional(),
  quietHours: z.object({ start: zHhMm, end: zHhMm }).nullable().optional()
})

const zSubmitInput = z.object({
  runId: z.string().min(1),
  personId: z.string().min(1),
  answers: z.array(z.string().max(STANDUP_LIMITS.answerMax)).min(1)
})

// ---------------------------------------------------------------------------
// AsyncStandups
// ---------------------------------------------------------------------------

/**
 * The async standup store: scheduled collection windows, responses from
 * humans and coworkers, deterministic digest assembly, action-item
 * extraction and quiet-hours-aware nudges.
 */
export class AsyncStandups extends EventSourcedStore<StandupsState> {
  readonly #now: () => number
  readonly #id: () => string
  readonly #emit: StandupEventSink | undefined
  readonly #roster: StandupRosterPort | undefined
  /** Serializes whole read-modify-commit mutations within this instance. */
  #tail: Promise<unknown> = Promise.resolve()

  constructor(opts: StoreOptions & { roster?: StandupRosterPort; emit?: StandupEventSink }) {
    const files = storeFilesFor(opts.dir, 'standups')
    super({
      logPath: files.logPath,
      snapshotPath: files.snapshotPath,
      fallback: emptyStandupsState,
      validateSnapshot: validateStandupsState,
      now: opts.now ?? Date.now
    })
    this.#now = opts.now ?? Date.now
    this.#id = opts.id ?? randomUUID
    this.#emit = opts.emit
    this.#roster = opts.roster
  }

  protected get storeName(): string {
    return 'standups'
  }

  /**
   * Configure (or replace) a team's standup: spec, timezone (default UTC),
   * question set (default yesterday/today/blockers), collection window and
   * quiet hours. The spec must parse; the timezone must resolve.
   */
  async configure(
    teamId: string,
    input: {
      spec: string
      timezone?: string
      questions?: string[]
      windowMs?: number
      quietHours?: { start: string; end: string } | null
    }
  ): Promise<StandupConfigRecord> {
    return this.#serial(() => this.#configure(teamId, input))
  }

  async #configure(
    teamId: string,
    input: {
      spec: string
      timezone?: string
      questions?: string[]
      windowMs?: number
      quietHours?: { start: string; end: string } | null
    }
  ): Promise<StandupConfigRecord> {
    if (typeof teamId !== 'string' || teamId.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'standups: teamId is required')
    }
    const valid = validateOrThrow(zConfigureInput, input, 'standup config input')
    parseStandupSpec(valid.spec) // validates the cron-like grammar
    const timezone = valid.timezone ?? 'UTC'
    try {
      localWallClock(this.#now(), timezone)
    } catch {
      throw new SelfImpulseError('INVALID_INPUT', `standups: unknown timezone ${timezone}`)
    }
    const now = this.#now()
    const record: StandupConfigRecord = {
      teamId,
      spec: valid.spec.trim(),
      timezone,
      questions: valid.questions ?? [...DEFAULT_STANDUP_QUESTIONS],
      windowMs: valid.windowMs ?? 4 * 60 * 60_000,
      quietHours: valid.quietHours ?? null,
      active: true,
      createdAt: now,
      updatedAt: now
    }
    validateOrThrow(zStandupConfig, record, 'standup config record')
    await this.commit('standup.configured', { config: record, at: now })
    this.#emitEvent({ type: 'standup.configured', teamId, spec: record.spec, at: iso(now) })
    return deepClone(record)
  }

  /** Pause or resume a team's standup (paused teams never open runs). */
  async setActive(teamId: string, active: boolean): Promise<StandupConfigRecord> {
    return this.#serial(async () => {
      const config = await this.#requireConfig(teamId)
      const now = this.#now()
      const updated: StandupConfigRecord = { ...config, active, updatedAt: now }
      validateOrThrow(zStandupConfig, updated, 'standup config record')
      await this.commit('standup.config-updated', { teamId, active, config: updated, at: now })
      return deepClone(updated)
    })
  }

  /** The team's standup configuration, or null. */
  async config(teamId: string): Promise<StandupConfigRecord | null> {
    const state = await this.snapshotState()
    const config = state.configs[teamId] ?? null
    return config === null ? null : deepClone(config)
  }

  /** Every configuration (diagnostics). */
  async listConfigs(): Promise<StandupConfigRecord[]> {
    const state = await this.snapshotState()
    return Object.values(state.configs)
      .sort((a, b) => a.teamId.localeCompare(b.teamId))
      .map((c) => deepClone(c))
  }

  /**
   * The scheduler tick. For every active configuration, resolve the most
   * recent occurrence at or before `now`; when that occurrence has no run
   * yet, open it (even if the window already closed — a missed round is
   * recorded, and its responses are rejected as late). Idempotent: the
   * same instant never opens two runs. Returns the runs opened by this
   * tick.
   */
  async tick(at?: number): Promise<StandupRunRecord[]> {
    return this.#serial(() => this.#tick(at))
  }

  async #tick(at?: number): Promise<StandupRunRecord[]> {
    const now = at ?? this.#now()
    const state = await this.snapshotState()
    const opened: StandupRunRecord[] = []
    for (const config of Object.values(state.configs)) {
      if (!config.active) continue
      const spec = parseStandupSpec(config.spec)
      const occurrence = occurrenceAtOrBefore(spec, now, config.timezone)
      if (occurrence === null) continue
      const already = Object.values(state.runs).some(
        (run) => run.teamId === config.teamId && run.opensAt === occurrence
      )
      if (already) continue
      const wall = localWallClock(occurrence, config.timezone)
      const run: StandupRunRecord = {
        id: this.#id(),
        teamId: config.teamId,
        dateKey: wall.dateKey,
        opensAt: occurrence,
        closesAt: occurrence + config.windowMs,
        responses: {},
        summary: null,
        nudged: []
      }
      validateOrThrow(zStandupRun, run, 'standup run record')
      await this.commit('standup.run-opened', { run, at: now })
      this.#emitEvent({
        type: 'standup.opened',
        teamId: run.teamId,
        runId: run.id,
        opensAt: iso(run.opensAt),
        closesAt: iso(run.closesAt),
        at: iso(now)
      })
      opened.push(run)
    }
    return opened.map((r) => deepClone(r))
  }

  /** One run, or null. */
  async run(runId: string): Promise<StandupRunRecord | null> {
    const state = await this.snapshotState()
    const run = state.runs[runId] ?? null
    return run === null ? null : deepClone(run)
  }

  /** A team's runs, newest first. */
  async runsForTeam(teamId: string): Promise<StandupRunRecord[]> {
    const state = await this.snapshotState()
    return Object.values(state.runs)
      .filter((r) => r.teamId === teamId)
      .sort((a, b) => b.opensAt - a.opensAt || a.id.localeCompare(b.id))
      .map((r) => deepClone(r))
  }

  /** The team's currently open run (window not closed), or null. */
  async openRun(teamId: string, at?: number): Promise<StandupRunRecord | null> {
    const now = at ?? this.#now()
    const runs = await this.runsForTeam(teamId)
    return runs.find((r) => r.opensAt <= now && now < r.closesAt) ?? null
  }

  /**
   * Submit (or re-submit, while the window is open) a response. Humans
   * and coworkers both answer. The window check is honest: `now` must lie
   * inside `[opensAt, closesAt)`; after that it is
   * `ROUTINE_WINDOW_CLOSED`. When a roster port is wired, only active
   * members may answer.
   */
  async submitResponse(input: {
    runId: string
    personId: string
    answers: string[]
  }): Promise<StandupResponseRecord> {
    return this.#serial(() => this.#submitResponse(input))
  }

  async #submitResponse(input: {
    runId: string
    personId: string
    answers: string[]
  }): Promise<StandupResponseRecord> {
    const valid = validateOrThrow(zSubmitInput, input, 'standup response input')
    const run = await this.#requireRun(valid.runId)
    const config = await this.#requireConfig(run.teamId)
    if (valid.answers.length !== config.questions.length) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `standups: expected ${config.questions.length} answers, got ${valid.answers.length}`
      )
    }
    const now = this.#now()
    if (now < run.opensAt || now >= run.closesAt) {
      throw new SelfImpulseError(
        'ROUTINE_WINDOW_CLOSED',
        `standups: run ${valid.runId} window is closed (closes at ${iso(run.closesAt)})`
      )
    }
    if (this.#roster !== undefined) {
      const members = await this.#roster.activeMembers(run.teamId)
      if (!members.includes(valid.personId)) {
        throw new SelfImpulseError(
          'CONFLICT',
          `standups: ${valid.personId} is not an active member of ${run.teamId}`
        )
      }
    }
    const existing = run.responses[valid.personId]
    const response: StandupResponseRecord = {
      personId: valid.personId,
      answers: [...valid.answers],
      submittedAt: existing?.submittedAt ?? now,
      editedAt: existing === undefined ? null : now
    }
    validateOrThrow(zStandupResponse, response, 'standup response record')
    await this.commit('standup.response-recorded', { runId: valid.runId, response, at: now })
    this.#emitEvent({
      type: 'standup.response.recorded',
      teamId: run.teamId,
      runId: valid.runId,
      personId: valid.personId,
      at: iso(now)
    })
    return deepClone(response)
  }

  /**
   * Assemble the deterministic digest: one section per question (responses
   * ordered by person id), action items extracted from checkbox syntax,
   * participants sorted, absentees from the roster, the whole thing
   * rendered as markdown and hashed. Requires the window to have closed
   * unless `force` is set. Emits `standup.summary.ready`. Idempotent: a
   * second call returns the persisted summary.
   */
  async buildSummary(runId: string, opts?: { force?: boolean }): Promise<StandupSummary> {
    return this.#serial(() => this.#buildSummary(runId, opts))
  }

  async #buildSummary(runId: string, opts?: { force?: boolean }): Promise<StandupSummary> {
    const run = await this.#requireRun(runId)
    if (run.summary !== null) return deepClone(run.summary)
    const now = this.#now()
    if (now < run.closesAt && opts?.force !== true) {
      throw new SelfImpulseError(
        'CONFLICT',
        `standups: run ${runId} window is still open (closes at ${iso(run.closesAt)}); pass force to assemble anyway`
      )
    }
    const config = await this.#requireConfig(run.teamId)
    const rosterMembers =
      this.#roster !== undefined ? await this.#roster.activeMembers(run.teamId) : []
    const summary = this.#assembleSummary(run, config, rosterMembers, now)
    validateOrThrow(zStandupSummary, summary, 'standup summary record')
    await this.commit('standup.summary-built', { runId, summary, at: now })
    this.#emitEvent({
      type: 'standup.summary.ready',
      teamId: run.teamId,
      runId,
      digestSha256: summary.digestSha256,
      at: iso(now)
    })
    return deepClone(summary)
  }

  /**
   * Compute the follow-up nudges for a run: the active members who have
   * not answered. While the team's quiet hours are active everyone moves
   * to `deferred` and `quiet` is true — a nudge computed at 3am waits for
   * the morning. Pure computation; use `sendNudges` to record and emit.
   */
  async nudges(runId: string, at?: number): Promise<NudgeReport> {
    const now = at ?? this.#now()
    const run = await this.#requireRun(runId)
    const config = await this.#requireConfig(run.teamId)
    const roster = this.#roster !== undefined ? await this.#roster.activeMembers(run.teamId) : []
    const answered = new Set(Object.keys(run.responses))
    const unanswered = roster.filter((personId) => !answered.has(personId)).sort()
    if (now >= run.closesAt) {
      return { runId, due: [], deferred: [], quiet: false, at: now }
    }
    const quiet = this.#inQuietHours(config, now)
    return {
      runId,
      due: quiet ? [] : unanswered,
      deferred: quiet ? unanswered : [],
      quiet,
      at: now
    }
  }

  /**
   * Send the due nudges for a run (quiet hours respected — nothing is
   * sent while quiet). Records the nudged people (audit) and emits one
   * `standup.nudged` event with the batch.
   */
  async sendNudges(runId: string): Promise<{ sent: string[]; deferred: string[]; quiet: boolean }> {
    return this.#serial(() => this.#sendNudges(runId))
  }

  async #sendNudges(runId: string): Promise<{ sent: string[]; deferred: string[]; quiet: boolean }> {
    const report = await this.nudges(runId)
    if (report.quiet || report.due.length === 0) {
      return { sent: [], deferred: report.deferred, quiet: report.quiet }
    }
    const run = await this.#requireRun(runId)
    const now = this.#now()
    const alreadyNudged = new Set(run.nudged.map((n) => n.personId))
    const fresh = report.due.filter((personId) => !alreadyNudged.has(personId))
    if (fresh.length === 0) {
      return { sent: [], deferred: [], quiet: false }
    }
    await this.commit('standup.nudges-sent', {
      runId,
      personIds: fresh,
      at: now
    })
    this.#emitEvent({
      type: 'standup.nudged',
      teamId: run.teamId,
      runId,
      personIds: fresh,
      at: iso(now)
    })
    return { sent: fresh, deferred: [], quiet: false }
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

  #assembleSummary(
    run: StandupRunRecord,
    config: StandupConfigRecord,
    rosterMembers: string[],
    builtAt: number
  ): StandupSummary {
    const respondents = Object.values(run.responses).sort((a, b) =>
      a.personId.localeCompare(b.personId)
    )
    const sections = config.questions.map((question, index) => ({
      question,
      responses: respondents.map((response) => ({
        personId: response.personId,
        body: response.answers[index] ?? ''
      }))
    }))
    const actionItems: TaskItem[] = []
    for (const response of respondents) {
      response.answers.forEach((answer, index) => {
        for (const item of extractActionItems(answer)) {
          actionItems.push({
            id: this.#id(),
            text: item.text.slice(0, 300),
            ownerPersonId: response.personId,
            done: item.done,
            answerIndex: index
          })
        }
      })
    }
    const participants = respondents.map((r) => r.personId)
    const absentees = rosterMembers.filter((p) => !participants.includes(p)).sort()
    const digest = renderDigest(run, config, sections, actionItems, participants, absentees)
    const digestSha256 = createHash('sha256').update(digest).digest('hex')
    return {
      runId: run.id,
      teamId: run.teamId,
      builtAt,
      sections,
      actionItems,
      participants,
      absentees,
      digest,
      digestSha256
    }
  }

  #inQuietHours(config: StandupConfigRecord, now: number): boolean {
    if (config.quietHours === null) return false
    const start = parseHhMm(config.quietHours.start)
    const end = parseHhMm(config.quietHours.end)
    if (start === null || end === null || start === end) return false
    const wall = localWallClock(now, config.timezone)
    return minutesInWindow(wall.minutes, { start, end })
  }

  async #requireRun(runId: string): Promise<StandupRunRecord> {
    const state = await this.snapshotState()
    const run = state.runs[runId]
    if (run === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `standups: run ${runId} does not exist`)
    }
    return run
  }

  async #requireConfig(teamId: string): Promise<StandupConfigRecord> {
    const state = await this.snapshotState()
    const config = state.configs[teamId]
    if (config === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `standups: team ${teamId} has no standup configuration`)
    }
    return config
  }

  #emitEvent(event: StandupEvent): void {
    if (this.#emit !== undefined) this.#emit(event)
  }

  protected applyEvent(state: StandupsState, event: WalEvent): StandupsState {
    switch (event.kind) {
      case 'standup.configured': {
        const body = parseEvent(zConfiguredEvent, event, 'standup.configured')
        return { ...state, configs: { ...state.configs, [body.config.teamId]: body.config } }
      }
      case 'standup.config-updated': {
        const body = parseEvent(zConfigUpdatedEvent, event, 'standup.config-updated')
        if (state.configs[body.config.teamId] === undefined) {
          throw corrupt(`standup.config-updated for unknown team ${body.config.teamId}`)
        }
        return { ...state, configs: { ...state.configs, [body.config.teamId]: body.config } }
      }
      case 'standup.run-opened': {
        const body = parseEvent(zRunOpenedEvent, event, 'standup.run-opened')
        if (state.runs[body.run.id] !== undefined) {
          throw corrupt(`standup.run-opened for existing run ${body.run.id}`)
        }
        return { ...state, runs: { ...state.runs, [body.run.id]: body.run } }
      }
      case 'standup.response-recorded': {
        const body = parseEvent(zResponseRecordedEvent, event, 'standup.response-recorded')
        const run = state.runs[body.runId]
        if (run === undefined) {
          throw corrupt(`standup.response-recorded for unknown run ${body.runId}`)
        }
        return {
          ...state,
          runs: {
            ...state.runs,
            [body.runId]: {
              ...run,
              responses: { ...run.responses, [body.response.personId]: body.response }
            }
          }
        }
      }
      case 'standup.summary-built': {
        const body = parseEvent(zSummaryBuiltEvent, event, 'standup.summary-built')
        const run = state.runs[body.runId]
        if (run === undefined) {
          throw corrupt(`standup.summary-built for unknown run ${body.runId}`)
        }
        if (run.summary !== null) return state
        return {
          ...state,
          runs: { ...state.runs, [body.runId]: { ...run, summary: body.summary } }
        }
      }
      case 'standup.nudges-sent': {
        const body = parseEvent(zNudgesSentEvent, event, 'standup.nudges-sent')
        const run = state.runs[body.runId]
        if (run === undefined) {
          throw corrupt(`standup.nudges-sent for unknown run ${body.runId}`)
        }
        const existing = new Set(run.nudged.map((n) => `${n.personId}:${n.at}`))
        const additions = body.personIds
          .map((personId) => ({ personId, at: body.at }))
          .filter((n) => !existing.has(`${n.personId}:${n.at}`))
        return {
          ...state,
          runs: {
            ...state.runs,
            [body.runId]: { ...run, nudged: [...run.nudged, ...additions] }
          }
        }
      }
      default:
        throw new SelfImpulseError('STORAGE_CORRUPT', `standups: unknown event kind ${event.kind}`)
    }
  }
}

/** The real empty state: no configs, no runs. */
export function emptyStandupsState(): StandupsState {
  return { configs: {}, runs: {} }
}

/** Validate a mirror document read from disk (throws on drift). */
export function validateStandupsState(raw: unknown): StandupsState {
  const parsed = zStandupsState.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'standups state file failed validation', {
      details: { issues: parsed.error.issues.map((i) => i.message) }
    })
  }
  return parsed.data as StandupsState
}

/** Render the deterministic markdown digest of a run. */
function renderDigest(
  run: StandupRunRecord,
  config: StandupConfigRecord,
  sections: StandupSummary['sections'],
  actionItems: TaskItem[],
  participants: string[],
  absentees: string[]
): string {
  const lines: string[] = []
  lines.push(`# Standup digest — ${run.teamId} — ${run.dateKey}`)
  lines.push('')
  sections.forEach((section, index) => {
    lines.push(`## ${index + 1}. ${section.question}`)
    if (section.responses.length === 0) {
      lines.push('_No responses._')
    } else {
      for (const response of section.responses) {
        lines.push(`- **${response.personId}**: ${response.body.length > 0 ? response.body : '_—_'}`)
      }
    }
    lines.push('')
  })
  lines.push('## Action items')
  if (actionItems.length === 0) {
    lines.push('_None._')
  } else {
    for (const item of actionItems) {
      lines.push(`- [${item.done ? 'x' : ' '}] ${item.text} — ${item.ownerPersonId}`)
    }
  }
  lines.push('')
  lines.push(`Participants: ${participants.length > 0 ? participants.join(', ') : '—'}`)
  lines.push(`Absent: ${absentees.length > 0 ? absentees.join(', ') : '—'}`)
  lines.push(
    `Window: ${new Date(run.opensAt).toISOString()} → ${new Date(run.closesAt).toISOString()} (${config.spec} @ ${config.timezone})`
  )
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Event bodies
// ---------------------------------------------------------------------------

const zConfiguredEvent = z.object({
  config: zStandupConfig,
  at: z.number().int().nonnegative()
})
const zConfigUpdatedEvent = z.object({
  teamId: z.string().min(1),
  active: z.boolean(),
  config: zStandupConfig,
  at: z.number().int().nonnegative()
})
const zRunOpenedEvent = z.object({
  run: zStandupRun,
  at: z.number().int().nonnegative()
})
const zResponseRecordedEvent = z.object({
  runId: z.string().min(1),
  response: zStandupResponse,
  at: z.number().int().nonnegative()
})
const zSummaryBuiltEvent = z.object({
  runId: z.string().min(1),
  summary: zStandupSummary,
  at: z.number().int().nonnegative()
})
const zNudgesSentEvent = z.object({
  runId: z.string().min(1),
  personIds: z.array(z.string().min(1)).min(1),
  at: z.number().int().nonnegative()
})

function parseEvent<T>(
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } },
  event: WalEvent,
  kind: string
): T {
  const parsed = schema.safeParse(event.body)
  if (!parsed.success) {
    throw new SelfImpulseError(
      'STORAGE_CORRUPT',
      `standups: malformed ${kind} event at seq ${event.seq}`
    )
  }
  return parsed.data
}

function corrupt(message: string): SelfImpulseError {
  return new SelfImpulseError('STORAGE_CORRUPT', `standups: ${message}`)
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}
