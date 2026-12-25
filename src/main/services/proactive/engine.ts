/**
 * The proactive engine proper.
 *
 *   triggers (bus) → observers (hypotheses) → relevance gate → inbox (durable
 *   proposals) → budget-gated interruption (one batched toast per look)
 *
 * and the person's side of the bargain: every finding is dismissible with a
 * reason, undoable through an activity log, and every decision moves the
 * observer's learned weight. Nothing here touches Electron, the store, or the
 * network — the service injects those seams. That is what lets the same engine
 * run in tests against a fake clock and a temp folder.
 *
 * Cycle rules worth naming:
 *   - one look at a time; triggers that land mid-look coalesce into the next
 *     one (the old service's "overlapping calls share the first" promise, kept);
 *   - a look gets ONE interruption credit at most, spent on one batched toast
 *     (surfacing lesson: batch it, never drip it);
 *   - quiet hours and the daily budget only gate the toast — the inbox is
 *     always complete and durable across restarts.
 */
import { basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readJsonTolerant } from '../../util'
import { TriggerBus } from './bus'
import {
  canSpendLlmCall,
  decideSurface,
  ensureDay,
  spendLlmCall,
  spendSurface,
  surfaceBudget
} from './budget'
import { CADENCE_FLOOR_MINUTES, CADENCE_CEILING_MINUTES } from './constants'
import { applyAct, applyDismiss, applyRestore, LEVEL_THRESHOLDS } from './feedback'
import { RelevanceGate, type Scorer } from './gate'
import {
  createDailyBriefObserver,
  createScratchObserver,
  createStaleWaitingObserver,
  createTaskObserver,
  createWorkspaceObserver,
  type DailyBriefDeps,
  type Observer,
  type ScratchDeps,
  type StaleWaitingDeps,
  type WorkspaceAnalyzer
} from './observers'
import { decideWake, isTimeZone } from './watcherPolicy'
import { ProactivePersistence, defaultState } from './persist'
import type {
  ActivityEntry,
  ActivityKind,
  DismissReason,
  EngineState,
  InsightCandidate,
  InsightRecord,
  ProactiveLevel,
  QuietHours,
  TriggerEvent,
  TriggerInput,
  WatchRecord
} from './types'

export interface CycleResult {
  raised: number
  refreshed: number
  rejected: number
  surfaced: boolean
  outcome: 'ok' | 'partial' | 'failed'
  watching: WatchRecord[]
  error: string | null
}

export interface EngineDeps {
  now: () => number
  dir: () => string
  /** Boundary-resolved watch roots, provided by the service. */
  workspaces: () => string[]
  /** Folder scanner; absent means no workspace observations (task events still work). */
  analyzer?: WorkspaceAnalyzer
  label?: (path: string) => string
  idFactory?: () => string
  /** The permissioned door: create a real task and run it; returns the task id. */
  createTaskAndRun?: (insight: InsightRecord) => Promise<string>
  /** Lets `act` refuse to start a second task for one finding. */
  taskExists?: (taskId: string) => boolean
  /** The app's existing stop path (audit spec §7.6): undoing an act stops the
   *  run through `agentRuntime.stop`, never a private abort of its own. */
  stopTask?: (taskId: string) => Promise<void>
  /** Stale-waiting observer seam (tasks/approvals waiting on a person). */
  staleWaiting?: StaleWaitingDeps
  /** Standing-checklist observer seam (the person's scratch file). */
  scratch?: ScratchDeps
  /** Daily-brief observer seam; the service owns due-ness and the lines. */
  dailyBrief?: DailyBriefDeps
  /** Cheap pending counts for the wake policy; absent means heartbeat
   *  looks are only cadence-gated, as before. `score` is the best pending
   *  signal score (0..100) and feeds digest deferral when present. */
  pendingWake?: () => Promise<{ count: number; urgent: boolean; lastDay: number; score?: number }>
  /** Per-mode attention posture (wake budget, quiet hours, digest line,
   *  brief hour, surface budget) for the wake policy and the interruption
   *  budget; absent means the policy defaults, as before. The person's own
   *  persisted quiet window and explicit surface budget always outrank the
   *  mode posture. */
  attention?: () => {
    budget?: number
    quietHours?: QuietHours | null
    digestBelowScore?: number
    briefHour?: number
    surfaceDailyBudget?: number
  }
  /** True only when the started task already finished — undo must not pretend
   *  to roll back work that is done. */
  taskIsDone?: (taskId: string) => boolean
  notify?: (message: string) => void
  /** Legacy flat file the pre-engine watcher wrote; imported once. */
  legacyInsightsFile?: () => string
}

export interface EngineSnapshot {
  insights: InsightRecord[]
  activity: ActivityEntry[]
  state: EngineState
  watching: WatchRecord[]
  running: boolean
  lastOutcome: CycleResult['outcome'] | null
  lastError: string | null
}

const LEVEL_PRESETS: Record<Exclude<ProactiveLevel, 'off'>, { cadenceMinutes: number; minSeverity: EngineState['minSeverity'] }> = {
  balanced: { cadenceMinutes: 30, minSeverity: 'suggestion' },
  high: { cadenceMinutes: 15, minSeverity: 'info' }
}

function iso(nowMs: number): string {
  return new Date(nowMs).toISOString()
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** Engine lifecycle events, emitted on `proactiveEmitter` and consumed by the
 *  bootstrap wiring (journal line per decision, a toast per genuine surface, an
 *  app reload per agent rename). Every activity kind the log knows about. */
export type ProactiveNoticeEvent = 'surfaceNotice'

export type ProactiveActivityEvent =
  | 'raised'
  | 'surfaced'
  | 'dismissed'
  | 'restored'
  | 'acted'
  | 'undo'
  | 'level'
  | 'failed'
  | 'nameChanged'

export const proactiveEmitter = new EventEmitter()
proactiveEmitter.setMaxListeners(32)

/** The one place allowed to interrupt the person with a toast. The budget and
 *  the quiet hours were already accounted for earlier — this is where the spending
 *  actually happens, and it is app-wide: if the Captain surface ever owns the
 *  interruption slot, this is the single hook to move. */
export function surfacesProactively(message: string): void {
  proactiveEmitter.emit('surfaceNotice', message)
}

export class ProactiveEngine {
  readonly bus: TriggerBus
  readonly gate = new RelevanceGate()
  private readonly persistence: ProactivePersistence
  private readonly observers: Observer[] = []
  private readonly unsubscribe: (() => void) | null = null

  private state: EngineState = defaultState(0)
  private insights: InsightRecord[] = []
  private activity: ActivityEntry[] = []
  private watching: WatchRecord[] = []
  private loaded = false
  private started = false
  private running: Promise<void> | null = null
  private pumping = false
  private queued: TriggerEvent[] = []
  private lastOutcome: CycleResult['outcome'] | null = null
  private lastError: string | null = null

  constructor(private readonly deps: EngineDeps) {
    this.persistence = new ProactivePersistence(deps.dir)
    this.bus = new TriggerBus({ now: deps.now, idFactory: deps.idFactory })
    if (deps.analyzer) this.observers.push(createWorkspaceObserver(deps.analyzer))
    this.observers.push(createTaskObserver())
    if (deps.staleWaiting) this.observers.push(createStaleWaitingObserver(deps.staleWaiting))
    if (deps.scratch) this.observers.push(createScratchObserver(deps.scratch))
    if (deps.dailyBrief) this.observers.push(createDailyBriefObserver(deps.dailyBrief))
    this.unsubscribe = this.bus.subscribe(undefined, (event) => this.handle(event))
  }

  /** Install (or remove) the cheap-BYOK relevance scorer. Null is the default
   *  and the honest state when no provider is configured. */
  setScorer(scorer: Scorer | null): void {
    this.gate.setScorer(scorer)
  }

  async start(): Promise<void> {
    await this.ensureLoaded()
    this.started = true
  }

  stop(): void {
    this.started = false
  }

  isStarted(): boolean {
    return this.started
  }

  /** The only way wakes enter the engine. Idempotent per debounce key. */
  publish(input: TriggerInput): TriggerEvent | null {
    return this.bus.publish(input)
  }

  label(path: string): string {
    if (this.deps.label) return this.deps.label(path)
    const name = basename(path.replace(/[\\/]+$/, ''))
    return name || path
  }

  getState(): EngineState {
    return { ...this.state, weights: { ...this.state.weights } }
  }

  isRunning(): boolean {
    return this.running !== null
  }

  /* ── the person's four doors ────────────────────────────────────────────── */

  /** The proposal inbox: everything currently worth a look, newest first. */
  getPendingInsights(): InsightRecord[] {
    return this.insights.filter((row) => row.status === 'open').map((row) => ({ ...row }))
  }

  listAll(): InsightRecord[] {
    return this.insights
      .slice()
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
      .map((row) => ({ ...row }))
  }

  listActivity(limit = 50): ActivityEntry[] {
    return this.activity.slice(-limit).reverse().map((entry) => ({ ...entry }))
  }

  /** Whole-log view for the pending `proactiveLog` IPC door (most recent first). */
  activityLog(limit = 100): ActivityEntry[] {
    return this.activity
      .slice(-Math.max(1, Math.min(500, limit)))
      .reverse()
      .map((entry) => ({ ...entry }))
  }

  /** Put a finding away, with the reason that teaches the engine. */
  async dismiss(id: string, reason: DismissReason = 'not_useful'): Promise<InsightRecord | null> {
    await this.ensureLoaded()
    const row = this.insights.find((item) => item.id === id)
    if (!row) return null
    if (row.status === 'dismissed') return { ...row }
    const previous = row.status
    row.status = 'dismissed'
    row.dismissedAt = iso(this.deps.now())
    row.dismissReason = reason
    this.pushActivity('dismissed', row, `Reason: ${reason}.`, {
      status: previous,
      dismissedAt: undefined,
      surfaced: row.surfaced,
      dismissReason: undefined
    })
    this.state.weights = applyDismiss(this.state.weights, row.origin, reason)
    await this.persistAll()
    return { ...row }
  }

  /** Undo the last decision. The activity log keeps what happened; the row
   *  goes back to open and the observer's penalty is partially relieved. */
  async restore(id: string): Promise<InsightRecord | null> {
    await this.ensureLoaded()
    const row = this.insights.find((item) => item.id === id)
    if (!row) return null
    if (row.status === 'open') return { ...row }
    const previous = row.status
    row.status = 'open'
    row.dismissedAt = undefined
    row.dismissReason = undefined
    row.undoneFrom = previous
    if (previous === 'acted') {
      /* Undo means something. Through the app's own stop path when the run is
       * still live; an honest sentence when the work already finished — the
       * engine does not roll back files; that is what Snapshots are for. */
      let note = 'Reopened.'
      if (row.taskId) {
        if (this.deps.taskIsDone?.(row.taskId)) {
          note = `Reopened. Its task had already finished — undo the work itself in Files/Snapshots; nothing here rolls back completed work.`
          row.taskId = undefined
        } else if (this.deps.stopTask) {
          try {
            await this.deps.stopTask(row.taskId)
            note = 'Reopened, and the task it started was stopped.'
            row.taskId = undefined
          } catch (error) {
            note = `Reopened, but stopping its task failed: ${errorMessage(error)}. Close the task yourself.`
          }
        } else {
          note = 'Reopened. This build has no door to stop the task it started; close it yourself.'
        }
      }
      row.actedAt = undefined
      row.actionError = undefined
      this.pushActivity('undo', row, note, {
        status: 'acted',
        actedAt: undefined
      })
    } else {
      this.pushActivity('restored', row, 'Undone back to Open.', { status: previous, dismissedAt: row.dismissedAt })
    }
    this.state.weights = applyRestore(this.state.weights, row.origin)
    await this.persistAll()
    return { ...row }
  }

  /**
   * Turn a finding into work through the app's real task pipeline, under the
   * user's own default permission mode (injected). Never destructive on its
   * own — that is the guardrail the whole design sits inside.
   */
  async act(id: string): Promise<InsightRecord> {
    await this.ensureLoaded()
    const row = this.insights.find((item) => item.id === id)
    if (!row) throw new Error('That finding is no longer here.')
    if (row.status === 'dismissed') throw new Error('You put this one away. Bring it back before acting on it.')
    if (!this.deps.createTaskAndRun) throw new Error('This build has no door to start work from a finding.')
    if (row.taskId && (!this.deps.taskExists || this.deps.taskExists(row.taskId))) return { ...row }
    if (row.taskId) row.taskId = undefined

    try {
      const taskId = await this.deps.createTaskAndRun({ ...row })
      row.status = 'acted'
      row.actedAt = iso(this.deps.now())
      row.taskId = taskId
      row.actionError = undefined
      this.pushActivity('acted', row, `Started task ${taskId}.`, { status: 'open', taskId: undefined })
      this.state.weights = applyAct(this.state.weights, row.origin)
    } catch (error) {
      row.actionError = errorMessage(error)
      this.pushActivity('failed', row, `Acting failed: ${errorMessage(error)}`)
      throw error
    }
    await this.persistAll()
    return { ...row }
  }

  /* ── level, quiet hours, budget ─────────────────────────────────────────── */

  /** The one honest switch. Presets write the real cadence/severity so the
   *  status view can never claim a level the engine does not run. */
  async setLevel(level: ProactiveLevel): Promise<EngineState> {
    await this.ensureLoaded()
    const previous = this.state.level
    this.state.level = level
    if (level !== 'off') {
      const preset = LEVEL_PRESETS[level]
      this.state.cadenceMinutes = preset.cadenceMinutes
      this.state.minSeverity = preset.minSeverity
    }
    if (previous !== level) {
      this.pushActivity('level', undefined, `Level changed from "${previous}" to "${level}".`)
    }
    await this.persistAll()
    return this.getState()
  }

  /** Explicit cadence/severity overrides (the pane's granular controls).
   *  The level re-derives from them so Off/Balanced/High stays truthful. */
  async patchSettings(input: {
    cadenceMinutes?: number
    minSeverity?: EngineState['minSeverity']
    dailyBrief?: boolean
    briefTimezone?: string
  }): Promise<EngineState> {
    await this.ensureLoaded()
    if (input.cadenceMinutes !== undefined) {
      const minutes = Math.round(input.cadenceMinutes)
      if (Number.isFinite(minutes)) {
        this.state.cadenceMinutes = Math.min(CADENCE_CEILING_MINUTES, Math.max(CADENCE_FLOOR_MINUTES, minutes))
      }
    }
    if (input.minSeverity !== undefined) this.state.minSeverity = input.minSeverity
    if (input.dailyBrief !== undefined) this.state.dailyBrief = input.dailyBrief === true
    if (input.briefTimezone !== undefined && isTimeZone(input.briefTimezone)) {
      this.state.briefTimezone = input.briefTimezone
    }
    if (this.state.level !== 'off') this.state.level = this.deriveLevel()
    await this.persistAll()
    return this.getState()
  }

  /** What Off/Balanced/High actually means, recomputed from live settings. */
  deriveLevel(): Exclude<ProactiveLevel, 'off'> {
    return this.state.cadenceMinutes <= 15 && this.state.minSeverity === 'info' ? 'high' : 'balanced'
  }

  async setQuietHours(quiet: QuietHours | null): Promise<EngineState> {
    await this.ensureLoaded()
    this.state.quietHours = quiet ? { start: quiet.start, end: quiet.end } : null
    await this.persistAll()
    return this.getState()
  }

  async setBudgetPerDay(limit: number | null): Promise<EngineState> {
    await this.ensureLoaded()
    this.state.budgetPerDay = typeof limit === 'number' && Number.isFinite(limit) && limit >= 0 ? Math.round(limit) : null
    await this.persistAll()
    return this.getState()
  }

  /* ── looks ──────────────────────────────────────────────────────────────── */

  /** Look now. Ignores the cadence, never the switch: `off` does not look. */
  async lookNow(): Promise<CycleResult> {
    await this.ensureLoaded()
    if (this.state.level === 'off') {
      return { raised: 0, refreshed: 0, rejected: 0, surfaced: false, outcome: 'ok', watching: [...this.watching], error: null }
    }
    // Let any queued wakes go first; the manual look then runs alone, which is
    // what keeps "overlapping calls share the first look" honest here.
    await this.flushCycles()
    const trigger: TriggerEvent = {
      kind: 'schedule_tick',
      occurredAt: this.deps.now(),
      payload: { force: 'true' },
      id: (this.deps.idFactory ?? (() => randomUUID()))(),
      key: `manual:${this.deps.now()}`,
      cooldownMs: 0
    }
    return this.runCycle([trigger])
  }

  private handle(event: TriggerEvent): void {
    if (!this.started) return
    this.queued.push(event)
    this.pump()
  }

  /** Runs the trigger queue to empty, one look per batch of coalesced wakes. */
  private pump(): void {
    if (this.pumping) return
    this.pumping = true
    this.running = (async () => {
      try {
        while (this.queued.length > 0) {
          const triggers = this.queued.splice(0, this.queued.length)
          await this.runCycle(triggers)
        }
      } finally {
        this.pumping = false
        this.running = null
      }
    })()
  }

  /** Test/shutdown seam: wait until every queued wake has been processed. */
  async flushCycles(): Promise<void> {
    while (this.running) await this.running
  }

  /** One look. Serial, guarded, and completely accountable for what it spent. */
  private async runCycle(triggers: readonly TriggerEvent[]): Promise<CycleResult> {
    await this.ensureLoaded()
    const now = this.deps.now()
    ensureDay(this.state, now)
    // Off means off: not one disk walk, not one model call spent by a stopped
    // watcher. The wakes simply die here.
    if (this.state.level === 'off') {
      void triggers
      return { raised: 0, refreshed: 0, rejected: 0, surfaced: false, outcome: 'ok', watching: this.watching.map((record) => ({ ...record })), error: null }
    }

    /* Wake policy: heartbeat/schedule wakes (never task events, never a
     * manual force) must earn the look — daily wake budget, debounce with
     * an urgent bypass, brief due-ness (watcherPolicy). A declined wake is
     * not a failed look; the next beat re-decides with fresh counts. */
    const heartbeatOnly = triggers.every((t) => t.kind === 'heartbeat' || t.kind === 'schedule_tick')
    const forced = triggers.some((t) => t.payload?.force === 'true')
    if (heartbeatOnly && !forced && this.deps.pendingWake) {
      const pending = await this.deps.pendingWake().catch(() => null)
      if (pending) {
        const attention = this.deps.attention?.() ?? {}
        const decision = decideWake({
          nowMs: now,
          state: {
            // Past the off-gate above, so enabled is true by construction.
            enabled: true,
            dailyBrief: this.state.dailyBrief,
            briefTimezone: this.state.briefTimezone,
            lastWakeAt: this.state.lastWakeAt,
            wakeDay: this.state.wakeDay,
            wakesOnDay: this.state.wakesOnDay,
            lastBriefOn: this.state.lastBriefOn
          },
          pending,
          budget: attention.budget,
          // The person's own persisted quiet window outranks the mode
          // posture: the mode supplies the default, the person overrides it.
          quietHours: this.state.quietHours ?? attention.quietHours ?? null,
          digestBelowScore: attention.digestBelowScore,
          briefHour: attention.briefHour,
          score: pending.score
        })
        if (!decision.wake) {
          await this.persistAll()
          return { raised: 0, refreshed: 0, rejected: 0, surfaced: false, outcome: 'ok', watching: this.watching.map((record) => ({ ...record })), error: null }
        }
        this.state.wakeDay = decision.utcDay
        this.state.wakesOnDay = decision.wakesOnDay
        this.state.lastWakeAt = now
      }
    }

    const ctx = {
      now: this.deps.now,
      workspaces: this.deps.workspaces,
      lastLookAt: this.state.lastLookAt,
      cadenceMs: Math.max(CADENCE_FLOOR_MINUTES, Math.min(CADENCE_CEILING_MINUTES, this.state.cadenceMinutes)) * 60_000,
      label: (path: string) => this.label(path),
      engineState: { ...this.state }
    }

    const candidates: InsightCandidate[] = []
    const watched: WatchRecord[] = []
    let failures = 0
    let didLook = false
    let sawWatch = false

    for (const trigger of triggers) {
      for (const observer of this.observers) {
        try {
          const result = await observer.onTrigger(trigger, ctx)
          candidates.push(...result.candidates)
          if (result.watch) {
            sawWatch = true
            watched.push(...result.watch)
          }
          if (result.looked) didLook = true
          if (result.watch && result.watch.some((record) => !record.readable)) failures += 1
        } catch (error) {
          failures += 1
          this.pushActivity('failed', undefined, `Observer "${observer.id}" broke: ${errorMessage(error)}`)
        }
      }
    }

    // Candidate-level dedupe: two triggers can describe the same finding.
    const byFingerprint = new Map<string, InsightCandidate>()
    for (const candidate of candidates) {
      const fp = this.gate.fingerprintFor(candidate)
      if (!byFingerprint.has(fp)) byFingerprint.set(fp, candidate)
    }

    let raised = 0
    let refreshed = 0
    let rejected = 0
    let cycleLlmCalls = 0
    const fresh: InsightRecord[] = []
    const knownView = () => this.insights.map((row) => ({ fingerprint: row.fingerprint, status: row.status }))

    for (const candidate of byFingerprint.values()) {
      const verdict = await this.gate.evaluate({ candidate, known: knownView(), state: this.state, cycleLlmCalls })
      if (verdict.verdict === 'reject') {
        rejected += 1
        continue
      }
      if (verdict.usedLlm) {
        cycleLlmCalls += 1
        if (canSpendLlmCall(this.state, now)) spendLlmCall(this.state, now)
      }
      const fp = this.gate.fingerprintFor(candidate)
      const existing = this.insights.find((row) => row.fingerprint === fp)
      if (existing) {
        if (existing.status === 'open') {
          existing.lastSeenAt = iso(now)
          existing.description = candidate.description
          existing.suggestedAction = candidate.suggestedAction
          existing.score = verdict.score
          refreshed += 1
        } else {
          rejected += 1
        }
        continue
      }
      const record: InsightRecord = {
        id: (this.deps.idFactory ?? (() => randomUUID()))().replace(/^/, `ins_`),
        title: candidate.title,
        description: candidate.description,
        severity: candidate.severity,
        suggestedAction: candidate.suggestedAction,
        sourceFile: candidate.sourceFile,
        timestamp: iso(now),
        workspacePath: candidate.workspacePath,
        workspaceLabel: candidate.workspaceLabel,
        fingerprint: fp,
        status: 'open',
        firstSeenAt: iso(now),
        lastSeenAt: iso(now),
        origin: candidate.origin,
        triggerKind: candidate.triggerKind,
        evidence: candidate.evidence,
        confidence: candidate.confidence,
        score: verdict.score,
        surfaced: false,
        taskId: candidate.taskId
      }
      this.insights.push(record)
      fresh.push(record)
      /* The brief is stamped sent only when it actually raised, so a
       * declined/skipped day still owes tomorrow's brief. */
      if (candidate.briefDay) this.state.lastBriefOn = candidate.briefDay
      this.pushActivity('raised', record, `Raised by "${record.origin}" (score ${record.score.toFixed(2)}).`, { status: 'open' })
      raised += 1
    }

    /* The interruption half: one batched toast for the whole look, and only
     * when quiet hours and the daily budget both say yes. */
    let surfaced = false
    if (fresh.length > 0) {
      // The mode's surface budget is only the default: an explicit budget
      // the person set (`budgetPerDay`) outranks it inside surfaceBudget.
      const decision = decideSurface(this.state, now, this.deps.attention?.().surfaceDailyBudget)
      if (decision === 'surface') {
        surfaced = true
        spendSurface(this.state, now)
        for (const record of fresh) record.surfaced = true
        const message =
          fresh.length === 1
            ? 'SelfImpulse found one thing worth a look.'
            : `SelfImpulse found ${fresh.length} things worth a look.`
        for (const record of fresh) this.pushActivity('surfaced', record, 'Active interruption paid for from the daily budget.')
        // `notify` is the single interruption seam the service owns (tests
        // inject their own; the app routes it through surfacesProactively →
        // a toast). The engine never toasts by itself.
        this.deps.notify?.(message)
      }
    }

    if (sawWatch) {
      this.watching = watched
      this.state.watching = watched
      /* What the watcher knows about is what the watcher watches: a folder
       * finding about a folder that left the list has nowhere to be acted on. */
      const folderKeyOf = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
      const settled = new Set(watched.filter((record) => record.readable && record.raisedCount === 0).map((record) => folderKeyOf(record.path)))
      const stillWatched = new Set(watched.map((record) => folderKeyOf(record.path)))
      this.insights = this.insights.filter(
        (row) =>
          row.origin !== 'workspace' ||
          /* read just now and nothing found: an open finding there has been settled */
          (!(row.status === 'open' && settled.has(folderKeyOf(row.workspacePath))) && stillWatched.has(folderKeyOf(row.workspacePath)))
      )
    }

    this.state.lastRejectedCount = rejected
    // The cadence clock moves only on a real walk; a wake that the cadence
    // swallowed must not push the next look further out (starving the timer).
    if (didLook) this.state.lastLookAt = now
    this.lastOutcome = failures === 0 ? 'ok' : watched.length > 0 && watched.every((record) => !record.readable) ? 'failed' : 'partial'
    this.lastError = failures > 0 ? (watched.find((record) => !record.readable)?.note ?? 'One observer failed this look.') : null
    await this.persistAll()

    return {
      raised,
      refreshed,
      rejected,
      surfaced,
      outcome: this.lastOutcome,
      watching: this.watching.map((record) => ({ ...record })),
      error: this.lastError
    }
  }

  snapshot(): EngineSnapshot {
    return {
      insights: this.listAll(),
      activity: this.listActivity(),
      state: this.getState(),
      watching: this.watching.map((record) => ({ ...record })),
      running: this.running !== null,
      lastOutcome: this.lastOutcome,
      lastError: this.lastError
    }
  }

  budgetView(): { spent: number; limit: number } {
    ensureDay(this.state, this.deps.now())
    return {
      spent: this.state.spentDay,
      limit: surfaceBudget(this.state, this.deps.attention?.().surfaceDailyBudget)
    }
  }

  thresholdForLevel(): number {
    return LEVEL_THRESHOLDS[this.state.level].accept
  }

  /* ── plumbing ───────────────────────────────────────────────────────────── */

  private pushActivity(
    kind: ActivityKind,
    insight: InsightRecord | undefined,
    detail: string,
    undo?: ActivityEntry['undo']
  ): void {
    const now = this.deps.now()
    const entry: ActivityEntry = {
      id: `act_${randomUUID()}`,
      at: iso(now),
      atMs: now,
      kind,
      insightId: insight?.id,
      title: insight?.title,
      detail,
      undo
    }
    this.activity.push(entry)
    if (this.activity.length > 400) this.activity = this.activity.slice(-300)
    // Every decision gets its consumer hooks: the bootstrap writes the journal
    // line from here; nothing about a listener may break the decision itself.
    try {
      proactiveEmitter.emit(kind, entry)
    } catch {
      // listener failures are the listener's business, not the engine's
    }
  }

  private async persistAll(): Promise<void> {
    await this.persistence.saveInsights(this.insights)
    await this.persistence.saveActivity(this.activity)
    await this.persistence.saveState(this.state)
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    this.state = await this.persistence.loadState(this.deps.now())
    this.insights = await this.persistence.loadInsights()
    this.activity = await this.persistence.loadActivity()
    this.watching = Array.isArray(this.state.watching) ? this.state.watching : []
    await this.migrateLegacy()
    this.loaded = true
  }

  /** First run in the new engine: import the flat watcher's rows so the person
   *  does not lose findings (or the record of what they dismissed) in the
   *  upgrade. One-shot; the presence of insights.json is what marks "migrated". */
  private async migrateLegacy(): Promise<void> {
    if (this.insights.length > 0 || !this.deps.legacyInsightsFile) return
    if (await this.persistence.hasAnyFile()) return
    type LegacyRow = {
      id: string
      title: string
      description: string
      severity: InsightRecord['severity']
      suggestedAction?: string
      sourceFile?: string
      timestamp: string
      workspacePath: string
      workspaceLabel: string
      fingerprint: string
      status: InsightRecord['status']
      firstSeenAt: string
      lastSeenAt: string
      dismissedAt?: string
      actedAt?: string
      taskId?: string
      actionError?: string
    }
    const rows = await readJsonTolerant<LegacyRow[]>(this.deps.legacyInsightsFile(), [])
    if (!Array.isArray(rows) || rows.length === 0) return
    for (const row of rows) {
      if (!row || typeof row.id !== 'string' || typeof row.title !== 'string' || typeof row.workspacePath !== 'string') continue
      const revived = this.insights.find((item) => item.fingerprint === row.fingerprint)
      if (revived) continue
      this.insights.push({
        ...row,
        origin: 'workspace',
        triggerKind: 'heartbeat',
        evidence: [{ kind: 'scan', detail: 'Carried over from the earlier folder watcher.', ref: row.workspacePath }],
        confidence: 0.6,
        score: 0.6,
        surfaced: true
      })
    }
  }
}
