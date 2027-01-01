/**
 * RECOVERR - durable-execution recovery over the records a crashed run leaves.
 *
 * A run's durable truth is spread across four stores, each with its own
 * authority:
 *
 *   step-journal/<taskId>.jsonl  what ran (hash-chained, append-only)
 *   run-control/run-control.json  how the run ended up (running/paused/terminal)
 *   effect-outbox/outbox.json     consequential effects staged but unresolved
 *   goal-graph/goals.json         the task's single-writer checkout lease
 *
 * RECOVERR reads them together and classifies each task:
 *
 *   recoverable  an unfinished journal step, a stale "running" handle, a
 *                paused run, or staged effect intents (non-terminal run)
 *   suspended    paused by RECOVERR (Run Control pause + an optional wake time)
 *   active       running and fresh - nothing to do
 *   terminal     Run Control ended it, or nothing is pending
 *   corrupt      the chain, a record shape, or a store cannot be trusted
 *
 * Recovery (`recover(taskId)`) verifies the journal hash chain and refuses a
 * terminal, corrupt or unknown-version run with a typed error. It then takes
 * the task's checkout lease (the single-writer fence), re-arms the durable
 * wakes that open timer steps still need, and reports - never executes -
 * staged effect intents. Committed effects are untouched by construction:
 * this service only ever reads `listPending`. The attempt itself is sealed
 * into the same journal under a deterministic idempotency key derived from
 * the run's real tip, so a repeated recover returns the same attempt instead
 * of re-arming twice. Every action writes a signed runtime-audit record.
 *
 * Corruption is tolerated by refusing, never by resetting: a journal line
 * that cannot be parsed, a broken chain, an unknown step kind, or an
 * unreadable RECOVERR ledger is reported as-is, and no store is rewritten to
 * "fix" it.
 */
import { promises as fs } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId } from '../util'
import { stepIdempotencyKey, stepJournalFilePath } from './stepJournal'
import type { StepJournal, StepRecord } from './stepJournal'
import type { RunControl, RunHandle } from './runControl'
import type { EffectOutbox, EffectIntent } from './effectOutbox'
import { GoalGraphError, LeaseHeldError } from './goalGraph'
import type { GoalGraph, Lease } from './goalGraph'
import type { WakeQueue } from './wakeQueue'
import type { RuntimeAuditEvent } from '@shared/audit'
import type {
  RecoverrAttemptView,
  RecoverrControlView,
  RecoverrReason,
  RecoverrRunState,
  RecoverrRunView,
  RecoverrStatusView
} from '@shared/recoverr'

/* ── Constants ──────────────────────────────────────────────────────────── */

/** Version of RECOVERR's own durable suspension ledger (state.json). */
export const RECOVERR_STATE_VERSION = 1
/** Namespace of the deterministic attempt idempotency key. Bump to invalidate replay. */
export const RECOVERR_ATTEMPT_VERSION = 'recoverr:recover:v1'
/** Step-id prefix that marks RECOVERR's own records inside a run journal. */
export const RECOVERR_STEP_PREFIX = 'recoverr:'
/** The one journal step RECOVERR writes: its recovery attempt. */
export const RECOVERR_STEP_ID = 'recoverr:recover'
/** A run with no activity for this long counts as interrupted. */
export const DEFAULT_RECOVERR_STALE_AFTER_MS = 120_000
/** How long the recovery lease fences a task. */
export const DEFAULT_RECOVERR_LEASE_TTL_MS = 120_000

/** Step kinds this build understands; anything else is an unknown version. */
const KNOWN_STEP_KINDS: ReadonlySet<string> = new Set([
  'model',
  'tool',
  'state',
  'timer',
  'approval',
  'note'
])

const TERMINAL_RUN_STATUSES: ReadonlySet<RunHandle['status']> = new Set([
  'cancelled',
  'killed',
  'completed',
  'failed'
])

/* ── Typed errors ───────────────────────────────────────────────────────── */

export type RecoverrErrorCode =
  | 'invalid-input'
  | 'not-found'
  | 'terminal'
  | 'corrupt'
  | 'unknown-version'
  | 'lease-held'
  | 'store-unreadable'

export interface RecoverrErrorDetail {
  taskId?: string
  brokenAt?: number
  holderId?: string
  expiresAt?: string
}

export class RecoverrError extends Error {
  override readonly name: string = 'RecoverrError'
  readonly code: RecoverrErrorCode
  readonly detail: RecoverrErrorDetail

  constructor(message: string, code: RecoverrErrorCode, detail: RecoverrErrorDetail = {}) {
    super(message)
    this.code = code
    this.detail = detail
  }
}

/* ── Small helpers ──────────────────────────────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

/** A task id: non-empty, bounded, trimmed. Path safety is the journal's own sanitization. */
function requireTaskId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!id || id.length > 200) {
    throw new RecoverrError('RECOVERR needs a task id (1-200 characters).', 'invalid-input')
  }
  return id
}

/** Minimal shape check for one journal line (the journal validates fully on append). */
function isStepRecordShape(value: unknown): value is StepRecord {
  if (!isRecord(value)) return false
  return (
    typeof value.seq === 'number' &&
    typeof value.taskId === 'string' &&
    value.taskId !== '' &&
    typeof value.stepId === 'string' &&
    typeof value.status === 'string' &&
    typeof value.hash === 'string' &&
    typeof value.prevHash === 'string' &&
    typeof value.startedAt === 'string'
  )
}

/**
 * Started steps that no later terminal record resolved, newest record per
 * step id. A retried step has several started records; only the last one can
 * still be open.
 */
export function openSteps(records: StepRecord[]): StepRecord[] {
  const seen = new Set<string>()
  const open: StepRecord[] = []
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index]!
    if (seen.has(record.stepId)) continue
    seen.add(record.stepId)
    if (record.status === 'started') open.push(record)
  }
  return open.reverse()
}

function lastRecordAt(records: StepRecord[]): string | null {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index]!
    const stamp = record.endedAt ?? record.startedAt
    if (typeof stamp === 'string' && Number.isFinite(Date.parse(stamp))) return stamp
  }
  return null
}

function latestHandleAt(handles: RunHandle[]): string | null {
  let latest: string | null = null
  let latestMs = Number.NEGATIVE_INFINITY
  for (const handle of handles) {
    const ms = Date.parse(handle.updatedAt)
    if (Number.isFinite(ms) && ms > latestMs) {
      latest = handle.updatedAt
      latestMs = ms
    }
  }
  return latest
}

function ageOf(stamp: string | null, nowMs: number): number {
  if (!stamp) return 0
  const ms = Date.parse(stamp)
  return Number.isFinite(ms) ? Math.max(0, nowMs - ms) : 0
}

/* ── Persisted RECOVERR ledger (suspensions only) ───────────────────────── */

export interface RecoverrSuspension {
  taskId: string
  at: string
  by: string
  until?: string
  runIds: string[]
}

interface RecoverrStateFile {
  version: typeof RECOVERR_STATE_VERSION
  suspensions: RecoverrSuspension[]
}

function parseSuspension(value: unknown): RecoverrSuspension | null {
  if (!isRecord(value)) return null
  const taskId = typeof value.taskId === 'string' ? value.taskId.trim() : ''
  if (!taskId) return null
  if (typeof value.at !== 'string' || !Number.isFinite(Date.parse(value.at))) return null
  const by = typeof value.by === 'string' ? value.by.trim() : ''
  if (!by) return null
  if (
    value.until !== undefined &&
    (typeof value.until !== 'string' || !Number.isFinite(Date.parse(value.until)))
  ) {
    return null
  }
  if (!Array.isArray(value.runIds) || value.runIds.some((id) => typeof id !== 'string')) {
    return null
  }
  return {
    taskId,
    at: value.at,
    by,
    ...(typeof value.until === 'string' ? { until: value.until } : {}),
    runIds: [...(value.runIds as string[])]
  }
}

/** One promise chain per ledger file, shared across instances in this process. */
const stateChains = new Map<string, Promise<void>>()

function enqueueStateOp<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = stateChains.get(key) ?? Promise.resolve()
  const current = previous.then(operation, operation)
  const tail = current.then(
    () => undefined,
    () => undefined
  )
  stateChains.set(key, tail)
  void tail.then(() => {
    if (stateChains.get(key) === tail) stateChains.delete(key)
  })
  return current
}

/* ── Ports and options ──────────────────────────────────────────────────── */

/**
 * The shared singletons RECOVERR reads through. Production resolves these
 * from services/agentSystems (never a second instance); tests inject
 * tmp-dir-backed instances.
 */
export interface RecoverrServices {
  stepJournal: StepJournal
  runControl: RunControl
  effectOutbox: EffectOutbox
  goalGraph: GoalGraph
  wakeQueue: WakeQueue
}

/** The task facts a row shows, read from the task store. */
export interface RecoverrTaskInfo {
  title: string
  engine: string
  agentId?: string
}

export interface RecoverrOptions {
  /** Data root for tests; production resolves getPaths().root lazily. */
  rootDir?: string
  now?: () => number
  staleAfterMs?: number
  leaseTtlMs?: number
  /** Fixed lease holder (tests); production mints one per recovery call. */
  holderId?: string
  services?: RecoverrServices
  audit?: (event: RuntimeAuditEvent) => Promise<boolean>
  taskInfo?: (taskId: string) => RecoverrTaskInfo | null
}

/** What one attempt stores in its journal record (versioned for replay). */
interface StoredAttempt {
  version: 1
  attemptId: string
  taskId: string
  at: string
  leaseEpoch: number
  openSteps: number
  rearmedTimers: number
  stagedEffects: string[]
  runIds: string[]
  auditRecorded: boolean
}

function parseStoredAttempt(value: unknown): StoredAttempt | null {
  if (!isRecord(value)) return null
  if (
    typeof value.attemptId !== 'string' ||
    typeof value.taskId !== 'string' ||
    typeof value.at !== 'string' ||
    typeof value.leaseEpoch !== 'number' ||
    typeof value.openSteps !== 'number' ||
    typeof value.rearmedTimers !== 'number' ||
    !Array.isArray(value.stagedEffects) ||
    value.stagedEffects.some((id) => typeof id !== 'string') ||
    !Array.isArray(value.runIds) ||
    value.runIds.some((id) => typeof id !== 'string') ||
    typeof value.auditRecorded !== 'boolean'
  ) {
    return null
  }
  return {
    version: 1,
    attemptId: value.attemptId,
    taskId: value.taskId,
    at: value.at,
    leaseEpoch: value.leaseEpoch,
    openSteps: value.openSteps,
    rearmedTimers: value.rearmedTimers,
    stagedEffects: [...(value.stagedEffects as string[])],
    runIds: [...(value.runIds as string[])],
    auditRecorded: value.auditRecorded
  }
}

/** The classified shape of one scanned task, before it becomes a view. */
interface ClassifyInput {
  taskId: string
  records: StepRecord[]
  corruptLines: number
  chain: { ok: boolean; brokenAt?: number } | null
  journalUnreadable: boolean
  fileMismatch: boolean
  duplicate: boolean
  handles: RunHandle[]
  handlesUnreadable: boolean
  staged: number
  suspension: RecoverrSuspension | null
  info: RecoverrTaskInfo | null
  mtimeMs: number | null
  nowMs: number
}

/* ── The service ───────────────────────────────────────────────────────── */

export class Recoverr {
  private readonly rootOverride?: string
  private readonly nowFn?: () => number
  private readonly staleAfterMs: number
  private readonly leaseTtlMs: number
  private readonly holderOverride?: string
  private readonly injectedServices?: RecoverrServices
  private readonly injectedAudit?: (event: RuntimeAuditEvent) => Promise<boolean>
  private readonly injectedTaskInfo?: (taskId: string) => RecoverrTaskInfo | null

  private resolvedServices: RecoverrServices | null = null
  private resolvedAudit: ((event: RuntimeAuditEvent) => Promise<boolean>) | null = null
  private resolvedTaskInfo: ((taskId: string) => RecoverrTaskInfo | null) | null = null

  constructor(options: RecoverrOptions = {}) {
    const root = typeof options.rootDir === 'string' ? options.rootDir.trim() : ''
    this.rootOverride = root || undefined
    this.nowFn = typeof options.now === 'function' ? options.now : undefined
    this.staleAfterMs = positiveOr(options.staleAfterMs, DEFAULT_RECOVERR_STALE_AFTER_MS)
    this.leaseTtlMs = positiveOr(options.leaseTtlMs, DEFAULT_RECOVERR_LEASE_TTL_MS)
    const holder = typeof options.holderId === 'string' ? options.holderId.trim() : ''
    this.holderOverride = holder || undefined
    this.injectedServices = options.services
    this.injectedAudit = options.audit
    this.injectedTaskInfo = options.taskInfo
  }

  /* ── Lazy wiring ─────────────────────────────────────────────────────── */

  private rootDir(): string {
    return this.rootOverride ?? getPaths().root
  }

  private nowMs(): number {
    if (!this.nowFn) return Date.now()
    const value = this.nowFn()
    return Number.isFinite(value) ? value : Date.now()
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString()
  }

  /**
   * The shared singletons. Imported lazily so this module stays cheap to
   * import and test environments never construct a second instance.
   */
  private async services(): Promise<RecoverrServices> {
    if (this.resolvedServices) return this.resolvedServices
    if (this.injectedServices) {
      this.resolvedServices = this.injectedServices
      return this.resolvedServices
    }
    const systems = await import('./agentSystems')
    this.resolvedServices = {
      stepJournal: systems.stepJournal,
      runControl: systems.runControl,
      effectOutbox: systems.effectOutbox,
      goalGraph: systems.goalGraph,
      wakeQueue: systems.wakeQueue
    }
    return this.resolvedServices
  }

  /** The signed runtime ledger's record door (never throws; false = not recorded). */
  private async audit(event: RuntimeAuditEvent): Promise<boolean> {
    if (!this.resolvedAudit) {
      if (this.injectedAudit) this.resolvedAudit = this.injectedAudit
      else {
        const { runtimeAudit } = await import('../audit/runtime')
        this.resolvedAudit = (next) => runtimeAudit.record(next)
      }
    }
    try {
      return await this.resolvedAudit(event)
    } catch {
      return false
    }
  }

  private async describeTask(taskId: string): Promise<RecoverrTaskInfo | null> {
    if (!this.resolvedTaskInfo) {
      if (this.injectedTaskInfo) this.resolvedTaskInfo = this.injectedTaskInfo
      else {
        const { store } = await import('../store')
        this.resolvedTaskInfo = (id) => {
          const task = store.getTask(id)
          if (!task) return null
          return {
            title: task.title,
            engine: task.engineId ?? task.mode,
            ...(task.agentId ? { agentId: task.agentId } : {})
          }
        }
      }
    }
    try {
      return this.resolvedTaskInfo(taskId)
    } catch {
      return null
    }
  }

  /* ── The suspension ledger ───────────────────────────────────────────── */

  private statePath(): string {
    return join(this.rootDir(), 'recoverr', 'state.json')
  }

  private async readState(): Promise<RecoverrStateFile> {
    return enqueueStateOp(this.statePath(), () => this.readStateLocked())
  }

  private async readStateLocked(): Promise<RecoverrStateFile> {
    let raw: string
    try {
      raw = await fs.readFile(this.statePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { version: RECOVERR_STATE_VERSION, suspensions: [] }
      }
      throw new RecoverrError(
        'RECOVERR cannot read its recovery ledger. It was left unchanged.',
        'store-unreadable'
      )
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new RecoverrError(
        'RECOVERR recovery ledger is corrupt (not valid JSON). It was left unchanged - nothing was reset.',
        'corrupt'
      )
    }
    if (!isRecord(parsed)) {
      throw new RecoverrError(
        'RECOVERR recovery ledger is corrupt (not a JSON object). It was left unchanged - nothing was reset.',
        'corrupt'
      )
    }
    if (parsed.version !== RECOVERR_STATE_VERSION) {
      throw new RecoverrError(
        `RECOVERR recovery ledger has unsupported version ${String(parsed.version)}; this build understands version ${RECOVERR_STATE_VERSION}. It was left unchanged.`,
        'unknown-version'
      )
    }
    if (!Array.isArray(parsed.suspensions)) {
      throw new RecoverrError(
        'RECOVERR recovery ledger is corrupt (no suspensions list). It was left unchanged - nothing was reset.',
        'corrupt'
      )
    }
    const suspensions: RecoverrSuspension[] = []
    const seen = new Set<string>()
    for (const entry of parsed.suspensions) {
      const suspension = parseSuspension(entry)
      if (!suspension || seen.has(suspension.taskId)) {
        throw new RecoverrError(
          'RECOVERR recovery ledger carries a malformed or duplicate suspension. It was left unchanged - nothing was reset.',
          'corrupt'
        )
      }
      seen.add(suspension.taskId)
      suspensions.push(suspension)
    }
    return { version: RECOVERR_STATE_VERSION, suspensions }
  }

  private async mutateState<T>(change: (state: RecoverrStateFile) => T): Promise<T> {
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.readStateLocked()
      const result = change(state)
      await atomicWriteFile(this.statePath(), JSON.stringify(state, null, 2))
      return result
    })
  }

  /* ── Shared reads ────────────────────────────────────────────────────── */

  private async handlesFor(taskId: string): Promise<RunHandle[]> {
    const services = await this.services()
    try {
      return services.runControl.listByTask(taskId)
    } catch (error) {
      throw new RecoverrError(
        `RECOVERR cannot read Run Control for "${taskId}": ${errorMessage(error)}. It was left unchanged.`,
        'store-unreadable',
        { taskId }
      )
    }
  }

  private async stagedFor(taskId: string): Promise<EffectIntent[]> {
    const services = await this.services()
    try {
      return await services.effectOutbox.listPending(taskId)
    } catch (error) {
      throw new RecoverrError(
        `RECOVERR cannot read the effect outbox for "${taskId}": ${errorMessage(error)}. It was left unchanged.`,
        'store-unreadable',
        { taskId }
      )
    }
  }

  private async journalExists(taskId: string): Promise<boolean> {
    try {
      await fs.access(stepJournalFilePath(taskId, this.rootDir()))
      return true
    } catch {
      return false
    }
  }

  private async recordsOrEmpty(taskId: string): Promise<StepRecord[]> {
    const services = await this.services()
    try {
      return await services.stepJournal.list(taskId)
    } catch {
      return []
    }
  }

  /** The wake lane for a task: its agent, else its run, else its journal, else the task itself. */
  private async laneFor(
    taskId: string,
    handles: RunHandle[],
    records: StepRecord[]
  ): Promise<string> {
    const info = await this.describeTask(taskId)
    const journalRun = [...records].reverse().find((record) => record.runId)?.runId
    return info?.agentId ?? handles[0]?.runId ?? journalRun ?? `task:${taskId}`
  }

  private normalizeUntil(until?: string): string | undefined {
    if (until === undefined) return undefined
    const text = String(until).trim()
    const ms = Date.parse(text)
    if (!text || !Number.isFinite(ms)) {
      throw new RecoverrError(
        `RECOVERR cannot read "${text}" as a wake time; give an ISO timestamp.`,
        'invalid-input'
      )
    }
    if (ms <= this.nowMs()) {
      throw new RecoverrError(
        'RECOVERR needs a wake time in the future; that instant has already passed.',
        'invalid-input'
      )
    }
    return new Date(ms).toISOString()
  }

  /* ── Classification ──────────────────────────────────────────────────── */

  private classify(input: ClassifyInput): RecoverrRunView {
    const journalRecords = input.records.filter(
      (record) => !record.stepId.startsWith(RECOVERR_STEP_PREFIX)
    )
    const unknownKind = journalRecords.find((record) => !KNOWN_STEP_KINDS.has(record.kind))
    const open = openSteps(journalRecords)
    const lastStepAt = lastRecordAt(journalRecords)
    const nonTerminal = input.handles.filter(
      (handle) => !TERMINAL_RUN_STATUSES.has(handle.status)
    )
    const running = nonTerminal.filter((handle) => handle.status === 'running')
    const paused = nonTerminal.filter((handle) => handle.status === 'paused')
    const terminal = input.handles.length > 0 && nonTerminal.length === 0

    const effectiveAt =
      lastStepAt ??
      latestHandleAt(input.handles) ??
      input.suspension?.at ??
      (input.mtimeMs !== null ? new Date(input.mtimeMs).toISOString() : null)
    const ageMs = ageOf(effectiveAt, input.nowMs)
    const stale = effectiveAt === null || ageMs >= this.staleAfterMs

    /* Every refusal first: a corrupt record can never be called recoverable. */
    const problems: string[] = []
    if (input.journalUnreadable) problems.push('Journal file is unreadable')
    if (input.corruptLines > 0) {
      problems.push(`${plural(input.corruptLines, 'journal line')} cannot be parsed`)
    }
    if (input.chain && !input.chain.ok) {
      problems.push(
        input.chain.brokenAt !== undefined
          ? `Journal chain is broken at step ${input.chain.brokenAt}`
          : 'Journal chain is broken'
      )
    }
    if (unknownKind) {
      problems.push(`Journal carries an unknown step kind ("${unknownKind.kind}")`)
    }
    if (input.fileMismatch) problems.push('Journal file name does not match its task id')
    if (input.duplicate) problems.push('Two journal files claim the same task id')
    if (input.handlesUnreadable) problems.push('Run Control is unreadable')
    const corrupt = problems.length > 0

    const reasons: RecoverrReason[] = []
    if (!corrupt) {
      if (open.length > 0) reasons.push('interrupted-step')
      if (paused.length > 0) reasons.push('run-paused')
      if (running.length > 0 && stale) reasons.push('interrupted-run')
      if (input.staged > 0 && (nonTerminal.length > 0 || input.handles.length === 0)) {
        reasons.push('staged-effects')
      }
      if (input.suspension && !terminal) reasons.push('recoverr-suspended')
    }

    let state: RecoverrRunState
    if (corrupt) state = 'corrupt'
    else if (terminal) state = 'terminal'
    else if (input.suspension) state = 'suspended'
    else if (reasons.length > 0) state = 'recoverable'
    else if (running.length > 0) state = 'active'
    else state = 'terminal'

    const detail: string[] = [...problems]
    if (!corrupt) {
      if (open.length > 0) detail.push(`${plural(open.length, 'unfinished step')}`)
      if (paused.length > 0) detail.push('run paused')
      if (running.length > 0 && stale) detail.push('run interrupted')
      if (input.staged > 0) detail.push(plural(input.staged, 'staged effect'))
      if (input.suspension) {
        detail.push(
          input.suspension.until ? `suspended until ${input.suspension.until}` : 'suspended'
        )
      }
      if (detail.length === 0 && state === 'active') detail.push('running')
      if (detail.length === 0 && state === 'terminal') detail.push('nothing pending')
    }

    const primaryHandle = nonTerminal[0] ?? input.handles[0]
    return {
      taskId: input.taskId,
      title: input.info?.title?.trim() || input.taskId,
      engine: input.info?.engine ?? 'unknown',
      state,
      reasons,
      reason: detail.join(' · '),
      runStatus: primaryHandle?.status ?? null,
      openSteps: open.length,
      stagedEffects: input.staged,
      lastStepAt: effectiveAt,
      ageMs,
      ...(input.suspension?.until ? { suspendedUntil: input.suspension.until } : {})
    }
  }

  /** One task's fresh classification (used by the control actions' replies). */
  private async classifyTask(taskId: string): Promise<RecoverrRunView> {
    const services = await this.services()
    const handles = await this.handlesFor(taskId)
    let records: StepRecord[] = []
    let chain: { ok: boolean; brokenAt?: number } | null
    try {
      records = await services.stepJournal.list(taskId)
      chain = await services.stepJournal.verifyChain(taskId)
    } catch {
      chain = { ok: false }
    }
    let staged = 0
    try {
      staged = (await services.effectOutbox.listPending(taskId)).length
    } catch {
      /* stays 0; the scan's unreadable list names the store */
    }
    let suspension: RecoverrSuspension | null = null
    try {
      suspension = (await this.readState()).suspensions.find((entry) => entry.taskId === taskId) ?? null
    } catch {
      /* the corrupt state already refuses the actions that need it */
    }
    return this.classify({
      taskId,
      records,
      corruptLines: 0,
      chain,
      journalUnreadable: false,
      fileMismatch: false,
      duplicate: false,
      handles,
      handlesUnreadable: false,
      staged,
      suspension,
      info: await this.describeTask(taskId),
      mtimeMs: null,
      nowMs: this.nowMs()
    })
  }

  /* ── Public reads ────────────────────────────────────────────────────── */

  /** Counts by state over every run the durable stores mention. */
  async status(): Promise<RecoverrStatusView> {
    const scan = await this.scan()
    return {
      counts: scan.counts,
      total: scan.entries.length,
      scannedAt: scan.scannedAt,
      unreadable: scan.unreadable
    }
  }

  /** Only runs that are recoverable (or suspended by RECOVERR), newest trouble first. */
  async list(): Promise<RecoverrRunView[]> {
    const scan = await this.scan()
    return scan.entries.filter(
      (entry) => entry.state === 'recoverable' || entry.state === 'suspended'
    )
  }

  private async scan(): Promise<{
    entries: RecoverrRunView[]
    counts: Record<RecoverrRunState, number>
    unreadable: string[]
    scannedAt: string
  }> {
    const services = await this.services()
    const nowMs = this.nowMs()
    const unreadable = new Set<string>()

    /* 1. Journal files: tolerant parse, task id from the records themselves. */
    interface ScannedJournal {
      file: string
      records: StepRecord[]
      corruptLines: number
      mtimeMs: number | null
      unreadable: boolean
    }
    const journals = new Map<string, ScannedJournal>()
    const duplicates = new Set<string>()
    const journalDir = join(this.rootDir(), 'step-journal')
    let names: string[] = []
    try {
      names = (await fs.readdir(journalDir)).filter((name) => name.endsWith('.jsonl')).sort()
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') unreadable.add('step-journal')
    }
    for (const name of names) {
      const file = join(journalDir, name)
      let raw: string
      try {
        raw = await fs.readFile(file, 'utf8')
      } catch {
        unreadable.add('step-journal')
        const id = basename(name, '.jsonl')
        if (!journals.has(id)) {
          journals.set(id, { file, records: [], corruptLines: 0, mtimeMs: null, unreadable: true })
        }
        continue
      }
      const mtimeMs = await fs
        .stat(file)
        .then((stat) => stat.mtimeMs)
        .catch(() => null)
      const records: StepRecord[] = []
      let corruptLines = 0
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue
        try {
          const parsed: unknown = JSON.parse(line)
          if (isStepRecordShape(parsed)) records.push(parsed)
          else corruptLines += 1
        } catch {
          corruptLines += 1
        }
      }
      const taskId = records[0]?.taskId ?? basename(name, '.jsonl')
      if (journals.has(taskId)) duplicates.add(taskId)
      else journals.set(taskId, { file, records, corruptLines, mtimeMs, unreadable: false })
    }

    /* 2. Staged effects: the outbox is the authority; this only counts them. */
    const staged = new Map<string, number>()
    try {
      for (const intent of await services.effectOutbox.listPending()) {
        staged.set(intent.taskId, (staged.get(intent.taskId) ?? 0) + 1)
      }
    } catch {
      unreadable.add('effect-outbox')
    }

    /* 3. Suspensions: RECOVERR's own ledger, refused (not reset) when corrupt. */
    const suspensions = new Map<string, RecoverrSuspension>()
    try {
      for (const suspension of (await this.readState()).suspensions) {
        suspensions.set(suspension.taskId, suspension)
      }
    } catch {
      unreadable.add('recoverr')
    }

    const taskIds = new Set<string>([
      ...journals.keys(),
      ...staged.keys(),
      ...suspensions.keys()
    ])

    const entries: RecoverrRunView[] = []
    for (const taskId of taskIds) {
      const journal = journals.get(taskId)
      let chain: { ok: boolean; brokenAt?: number } | null = null
      let fileMismatch = false
      if (journal && !journal.unreadable) {
        try {
          const expected = resolve(stepJournalFilePath(taskId, this.rootDir()))
          if (expected !== resolve(journal.file)) fileMismatch = true
          else chain = await services.stepJournal.verifyChain(taskId)
        } catch {
          chain = { ok: false }
        }
      }
      let handles: RunHandle[] = []
      let handlesUnreadable = false
      try {
        handles = services.runControl.listByTask(taskId)
      } catch {
        handlesUnreadable = true
        unreadable.add('run-control')
      }
      entries.push(
        this.classify({
          taskId,
          records: journal?.records ?? [],
          corruptLines: journal?.corruptLines ?? 0,
          chain,
          journalUnreadable: journal?.unreadable ?? false,
          fileMismatch,
          duplicate: duplicates.has(taskId),
          handles,
          handlesUnreadable,
          staged: staged.get(taskId) ?? 0,
          suspension: suspensions.get(taskId) ?? null,
          info: await this.describeTask(taskId),
          mtimeMs: journal?.mtimeMs ?? null,
          nowMs
        })
      )
    }

    const rank: Record<RecoverrRunState, number> = {
      recoverable: 0,
      suspended: 1,
      corrupt: 2,
      active: 3,
      terminal: 4
    }
    entries.sort((a, b) => rank[a.state] - rank[b.state] || b.ageMs - a.ageMs)

    const counts: Record<RecoverrRunState, number> = {
      recoverable: 0,
      suspended: 0,
      active: 0,
      terminal: 0,
      corrupt: 0
    }
    for (const entry of entries) counts[entry.state] += 1

    return {
      entries,
      counts,
      unreadable: [...unreadable].sort(),
      scannedAt: new Date(nowMs).toISOString()
    }
  }

  /* ── Recovery ────────────────────────────────────────────────────────── */

  /**
   * Recover one interrupted run:
   *
   *  1. verify the journal hash chain and read its state;
   *  2. refuse terminal, corrupt or unknown-version runs with a typed error;
   *  3. take the task's checkout lease (single-writer fence);
   *  4. replay a recorded attempt for this exact run state, or
   *     re-arm the durable wakes open timer steps still need;
   *  5. report staged effects (never execute them, never touch committed ones);
   *  6. seal the attempt into the journal under its idempotency key and write
   *     the signed audit record.
   */
  async recover(taskId: string): Promise<RecoverrAttemptView> {
    const id = requireTaskId(taskId)
    const services = await this.services()
    /* RECOVERR's own ledger must be readable (and a known version) before it acts. */
    await this.readState()

    let records: StepRecord[]
    try {
      records = await services.stepJournal.list(id)
    } catch (error) {
      /* The journal refused a torn/foreign line. The chain walk still runs
         (it tolerates tampered data) so the error can say where it broke. */
      let brokenAt: number | undefined
      try {
        const verification = await services.stepJournal.verifyChain(id)
        if (!verification.ok) brokenAt = verification.brokenAt
      } catch {
        /* no location available - the refusal below still stands */
      }
      throw new RecoverrError(
        `RECOVERR cannot read the step journal for "${id}": ${errorMessage(error)}. It was left unchanged.`,
        'corrupt',
        { taskId: id, ...(brokenAt !== undefined ? { brokenAt } : {}) }
      )
    }
    if (records.length === 0) {
      const stagedWithoutJournal = await this.stagedFor(id)
      throw new RecoverrError(
        stagedWithoutJournal.length > 0
          ? `RECOVERR found no step journal for "${id}", so there is no run to recover or replay. Its ${plural(stagedWithoutJournal.length, 'staged effect')} must be reconciled through the effect outbox instead.`
          : `RECOVERR found no step journal for "${id}", so there is no run to recover.`,
        'not-found',
        { taskId: id }
      )
    }
    const unknown = records.find((record) => !KNOWN_STEP_KINDS.has(record.kind))
    if (unknown) {
      throw new RecoverrError(
        `RECOVERR does not understand step kind "${unknown.kind}" in "${id}" (step ${unknown.stepId}); this journal was written by a newer build.`,
        'unknown-version',
        { taskId: id }
      )
    }
    const verification = await services.stepJournal.verifyChain(id)
    if (!verification.ok) {
      throw new RecoverrError(
        `RECOVERR refuses "${id}": its journal hash chain is broken${
          verification.brokenAt !== undefined ? ` at step ${verification.brokenAt}` : ''
        }. Nothing was reset.`,
        'corrupt',
        {
          taskId: id,
          ...(verification.brokenAt !== undefined ? { brokenAt: verification.brokenAt } : {})
        }
      )
    }

    const handles = await this.handlesFor(id)
    const nonTerminal = handles.filter((handle) => !TERMINAL_RUN_STATUSES.has(handle.status))
    if (handles.length > 0 && nonTerminal.length === 0) {
      throw new RecoverrError(
        `RECOVERR refuses "${id}": its run is ${handles[0]!.status} (terminal) and cannot be recovered.`,
        'terminal',
        { taskId: id }
      )
    }

    const staged = await this.stagedFor(id)
    const journalRecords = records.filter(
      (record) => !record.stepId.startsWith(RECOVERR_STEP_PREFIX)
    )
    const open = openSteps(journalRecords)
    if (handles.length === 0 && open.length === 0 && staged.length === 0) {
      throw new RecoverrError(
        `RECOVERR found nothing pending for "${id}": every journaled step is resolved and no run or staged effect is interrupted.`,
        'terminal',
        { taskId: id }
      )
    }

    /* The attempt key covers the run's real tip - RECOVERR's own records are
       excluded, so re-running recover after a recorded attempt hashes the
       same state and replays instead of acting twice. */
    const baseTip = [...journalRecords].reverse().find((record) => record.hash)?.hash ?? ''
    const attemptId = stepIdempotencyKey([RECOVERR_ATTEMPT_VERSION, id, baseTip])
    const recorded = await services.stepJournal.lookup(id, attemptId)
    if (recorded) return recoverrAttemptFromRecord(recorded, true)

    const holder = this.holderOverride ?? `recoverr:${process.pid}:${newId()}`
    let lease: Lease
    try {
      lease = await services.goalGraph.checkout(id, holder, this.leaseTtlMs)
    } catch (error) {
      if (error instanceof LeaseHeldError) {
        throw new RecoverrError(
          `RECOVERR cannot recover "${id}" now: the task lease is held by "${error.holderId}"${
            error.expiresAt ? ` until ${error.expiresAt}` : ''
          }.`,
          'lease-held',
          {
            taskId: id,
            ...(error.holderId ? { holderId: error.holderId } : {}),
            ...(error.expiresAt ? { expiresAt: error.expiresAt } : {})
          }
        )
      }
      if (error instanceof GoalGraphError) {
        throw new RecoverrError(
          `RECOVERR cannot take the task lease for "${id}": ${error.message} It was left unchanged.`,
          'store-unreadable',
          { taskId: id }
        )
      }
      throw error
    }

    try {
      const runId =
        nonTerminal[0]?.runId ??
        journalRecords[journalRecords.length - 1]?.runId ??
        `recoverr:${id}`
      const begin = await services.stepJournal.begin(id, runId, RECOVERR_STEP_ID, 'note', 'RECOVERR recovery', {
        idempotencyKey: attemptId
      })
      if (begin.status === 'skipped') return recoverrAttemptFromRecord(begin, true)

      /* Re-arm durable timers: an open timer step gets its wake back.
         Repeatable by construction - a crash after this is recovered again
         because the attempt record was never completed. */
      const lane = await this.laneFor(id, handles, journalRecords)
      let rearmedTimers = 0
      for (const step of open) {
        if (step.kind !== 'timer') continue
        services.wakeQueue.enqueue({
          agentId: step.runId || lane,
          reason: 'timer',
          taskId: id,
          detail: `Re-armed by RECOVERR for step ${step.stepId}`
        })
        rearmedTimers += 1
      }

      const at = this.nowIso()
      const auditRecorded = await this.audit({
        actor: 'system',
        actorId: 'recoverr',
        taskId: id,
        runId,
        action: 'recoverr.recover',
        outcome: 'ok',
        target: id,
        detail: `Recovery attempt ${attemptId.slice(0, 12)}: ${plural(open.length, 'open step')}, ${plural(rearmedTimers, 'timer')} re-armed, ${plural(staged.length, 'staged effect')} left untouched.`,
        metadata: {
          attemptId,
          leaseEpoch: lease.epoch,
          openSteps: open.length,
          rearmedTimers,
          stagedEffects: staged.length,
          runIds: handles.map((handle) => handle.runId)
        }
      })

      const payload: StoredAttempt = {
        version: 1,
        attemptId,
        taskId: id,
        at,
        leaseEpoch: lease.epoch,
        openSteps: open.length,
        rearmedTimers,
        stagedEffects: staged.map((intent) => intent.id),
        runIds: handles.map((handle) => handle.runId),
        auditRecorded
      }
      await services.stepJournal.complete(id, runId, RECOVERR_STEP_ID, payload)
      return {
        attemptId,
        taskId: id,
        at,
        repeated: false,
        leaseEpoch: lease.epoch,
        openSteps: open.length,
        rearmedTimers,
        stagedEffects: [...payload.stagedEffects],
        runIds: [...payload.runIds],
        auditRecorded
      }
    } finally {
      /* The lease fences this operation. The runtime does not consult goal
         leases today, so holding it past the attempt would only block the
         next recovery until TTL; release and let the epoch advance. */
      try {
        await services.goalGraph.release(id, holder)
      } catch {
        /* already expired or taken over - the attempt itself is recorded */
      }
    }
  }

  /* ── Control ─────────────────────────────────────────────────────────── */

  /** Pause the task's runs (and record an optional wake time) until resumed. */
  async suspend(taskId: string, until?: string): Promise<RecoverrControlView> {
    const id = requireTaskId(taskId)
    const untilIso = this.normalizeUntil(until)
    const services = await this.services()
    const handles = await this.handlesFor(id)
    const nonTerminal = handles.filter((handle) => !TERMINAL_RUN_STATUSES.has(handle.status))
    if (handles.length > 0 && nonTerminal.length === 0) {
      throw new RecoverrError(
        `RECOVERR cannot suspend "${id}": its run is ${handles[0]!.status} (terminal).`,
        'terminal',
        { taskId: id }
      )
    }
    if (
      handles.length === 0 &&
      !(await this.journalExists(id)) &&
      (await this.stagedFor(id)).length === 0
    ) {
      throw new RecoverrError(
        `RECOVERR found nothing to suspend for "${id}".`,
        'not-found',
        { taskId: id }
      )
    }

    const runIds: string[] = []
    for (const handle of nonTerminal) {
      runIds.push(handle.runId)
      if (handle.status === 'running') {
        services.runControl.pause(
          handle.runId,
          untilIso ? `RECOVERR suspended until ${untilIso}` : 'RECOVERR suspended'
        )
      }
    }
    const lane = await this.laneFor(id, handles, await this.recordsOrEmpty(id))
    if (untilIso) {
      services.wakeQueue.setTimer(
        lane,
        Math.max(1, Math.ceil((Date.parse(untilIso) - this.nowMs()) / 1000))
      )
    }
    await this.mutateState((state) => {
      state.suspensions = state.suspensions.filter((entry) => entry.taskId !== id)
      state.suspensions.push({
        taskId: id,
        at: this.nowIso(),
        by: 'recoverr',
        ...(untilIso ? { until: untilIso } : {}),
        runIds
      })
    })
    await this.audit({
      actor: 'system',
      actorId: 'recoverr',
      taskId: id,
      action: 'recoverr.suspend',
      outcome: 'ok',
      target: id,
      detail: `Suspended ${plural(runIds.length, 'run')}${untilIso ? ` until ${untilIso}` : ''}.`,
      metadata: { runIds, until: untilIso ?? null }
    })
    return { action: 'suspend', at: this.nowIso(), run: await this.classifyTask(id) }
  }

  /** Clear a suspension: resume paused runs and wake the task. */
  async resume(taskId: string): Promise<RecoverrControlView> {
    const id = requireTaskId(taskId)
    const services = await this.services()
    const state = await this.readState()
    const suspended = state.suspensions.some((entry) => entry.taskId === id)
    const handles = await this.handlesFor(id)
    if (!suspended && handles.length === 0 && !(await this.journalExists(id))) {
      throw new RecoverrError(`RECOVERR found nothing to resume for "${id}".`, 'not-found', {
        taskId: id
      })
    }
    const resumed: string[] = []
    for (const handle of handles) {
      if (handle.status !== 'paused') continue
      services.runControl.resume(handle.runId)
      resumed.push(handle.runId)
    }
    const lane = await this.laneFor(id, handles, await this.recordsOrEmpty(id))
    services.wakeQueue.setTimer(lane, null)
    services.wakeQueue.enqueue({
      agentId: lane,
      reason: 'manual',
      taskId: id,
      detail: 'Resumed from RECOVERR'
    })
    await this.mutateState((next) => {
      next.suspensions = next.suspensions.filter((entry) => entry.taskId !== id)
    })
    await this.audit({
      actor: 'system',
      actorId: 'recoverr',
      taskId: id,
      action: 'recoverr.resume',
      outcome: 'ok',
      target: id,
      detail: `Resumed ${plural(resumed.length, 'paused run')}.`,
      metadata: { runIds: resumed }
    })
    return { action: 'resume', at: this.nowIso(), run: await this.classifyTask(id) }
  }

  /**
   * Cancel the task's non-terminal runs and its suspension. Staged effect
   * intents are deliberately left staged: they are the evidence for a manual
   * compensation, and cancelling them here would hide it.
   */
  async cancel(taskId: string, reason?: string): Promise<RecoverrControlView> {
    const id = requireTaskId(taskId)
    const services = await this.services()
    const state = await this.readState()
    const handles = await this.handlesFor(id)
    const nonTerminal = handles.filter((handle) => !TERMINAL_RUN_STATUSES.has(handle.status))
    const suspended = state.suspensions.some((entry) => entry.taskId === id)
    if (nonTerminal.length === 0 && !suspended) {
      throw new RecoverrError(
        handles.length > 0
          ? `RECOVERR found nothing to cancel for "${id}": its run is already ${handles[0]!.status}.`
          : `RECOVERR found nothing to cancel for "${id}".`,
        handles.length > 0 ? 'terminal' : 'not-found',
        { taskId: id }
      )
    }
    const text =
      typeof reason === 'string' && reason.trim() ? reason.trim() : 'Cancelled from RECOVERR'
    const runIds: string[] = []
    for (const handle of nonTerminal) {
      services.runControl.cancel(handle.runId, text)
      runIds.push(handle.runId)
    }
    const lane = await this.laneFor(id, handles, await this.recordsOrEmpty(id))
    services.wakeQueue.setTimer(lane, null)
    await this.mutateState((next) => {
      next.suspensions = next.suspensions.filter((entry) => entry.taskId !== id)
    })
    await this.audit({
      actor: 'system',
      actorId: 'recoverr',
      taskId: id,
      action: 'recoverr.cancel',
      outcome: 'ok',
      target: id,
      detail: `${plural(runIds.length, 'run')} cancelled: ${text}`,
      metadata: { runIds, reason: text }
    })
    return { action: 'cancel', at: this.nowIso(), run: await this.classifyTask(id) }
  }
}

function positiveOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

/**
 * Rebuild an attempt view from its sealed journal record. A record this build
 * cannot read is refused - guessing zeros would pretend the attempt was empty.
 */
function recoverrAttemptFromRecord(record: StepRecord, repeated: boolean): RecoverrAttemptView {
  if (isRecord(record.result) && record.result.version !== undefined && record.result.version !== 1) {
    throw new RecoverrError(
      `RECOVERR recorded attempt in "${record.taskId}" has unsupported version ${String(record.result.version)}.`,
      'unknown-version',
      { taskId: record.taskId }
    )
  }
  const stored = parseStoredAttempt(record.result)
  if (!stored) {
    throw new RecoverrError(
      `RECOVERR cannot read its recorded attempt for "${record.taskId}" (step ${record.seq}); refusing to guess.`,
      'corrupt',
      { taskId: record.taskId }
    )
  }
  return {
    attemptId: stored.attemptId,
    taskId: stored.taskId,
    at: stored.at,
    repeated,
    leaseEpoch: stored.leaseEpoch,
    openSteps: stored.openSteps,
    rearmedTimers: stored.rearmedTimers,
    stagedEffects: [...stored.stagedEffects],
    runIds: [...stored.runIds],
    auditRecorded: stored.auditRecorded
  }
}

/** The one RECOVERR instance (lazy stores; import never touches disk). */
export const recoverr = new Recoverr()
