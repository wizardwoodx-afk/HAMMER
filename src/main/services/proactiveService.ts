/**
 * Proactive mode: the watcher that raises work before it is asked for.
 *
 * This file used to BE the watcher. It is now the wiring: the real engine lives
 * in `./proactive/**` (trigger bus → observers → relevance gate → budget-gated
 * proposal inbox → activity log → feedback learning), and this service binds it
 * to the running app — the same seams the old code had, in the same order:
 *
 *   - it still rides the heartbeat the app already beats (`selfImpulseAutonomousEngine`
 *     fires every minute), debounced, cadence-gated, and now additionally
 *     idle-gated: while tasks are running, events speak for themselves and the
 *     beat stays quiet (PROACTIVE_PRINCIPLES.md §1, event-first);
 *   - task lifecycle is now a real trigger source: `done` with open plan items
 *     and `error` endings wake the engine at task boundaries, not on a timer;
 *   - findings still survive restarts — now in `data/proactive/` (insights,
 *     activity, state) via atomic writes, with the old flat file imported once;
 *   - a folder it cannot read still says so on the screen instead of reporting
 *     "all clear", and only through `resolveScanRoot` — a path the renderer
 *     merely typed is a request, not an authority;
 *   - `actNow` still hands the finding to the app's real task-creation path
 *     (`store.createTask` + `agentRuntime.sendMessage`) under the user's own
 *     default permission mode. Nothing here runs a model on its own authority;
 *     the optional relevance scorer goes through the same BYOK `streamCompletion`
 *     the rest of the app uses, inside a per-day / per-cycle call budget.
 *
 * The doors `ipc.ts` registered (`list/refresh/dismiss/restore/actNow/setConfig`)
 * keep their exact shapes, and the engine facade adds the honest level switch:
 * `getPendingInsights` / `dismiss` / `restore` / `setLevel`.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getPaths, taskWorkspace } from '../paths'
import { approvals } from '../approvals'
import { atomicWriteJson, dataFallbackDir, readJsonTolerant } from '../util'
import { atomicWriteFile } from '../atomic'
import { modeCapabilities } from '../../shared/modes'
import { decideWake, scoreSignal, OVERDUE_AFTER_MS } from './proactive/watcherPolicy'
import type { StaleWaitingItem } from './proactive/observers'
import { resolveScanRoot } from '../enterprise/ipc'
import { store } from '../store'
import { agentRuntime } from '../agent/runtime'
import { subscribeTaskEvents, toast } from '../emitter'
import { kubernisEngine, workspaceLabel } from '../selfimpulse/mneme/proactive'
import { selfImpulseAutonomousEngine, type AutonomousEvent } from './autonomousEngine'
import { companyService } from '../company'
import { runCompanyHeartbeatPass } from '../company/tick'
import { nomosGate } from '../nomos'
import { ProactiveEngine, type EngineSnapshot } from './proactive/engine'
import { proactiveEmitter, surfacesProactively } from './proactive/engine'
import { createBYOKScorer } from './proactive/llmScorer'
import { HEARTBEAT_DEBOUNCE_MS, MAX_TASK_WORKSPACES, MAX_WATCH_ROOTS } from './proactive/constants'
import { ActiveSelfEngine } from './activeself/engine'
import type { DismissReason, ProactiveLevel } from './proactive/types'
import type {
  ProactiveConfig,
  ProactiveInsight,
  ProactiveRunOutcome,
  ProactiveSnapshot,
  ProactiveStatus,
  ProactiveWatchState
} from '@shared/types'

interface ServiceConfig {
  folders: string[]
  includeTaskWorkspaces: boolean
}

const DEFAULT_CONFIG: ServiceConfig = { folders: [], includeTaskWorkspaces: true }

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function folderKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function normalizeFolders(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Map<string, string>()
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const trimmed = entry.trim()
    if (!trimmed) continue
    const key = folderKey(trimmed)
    if (!seen.has(key)) seen.set(key, trimmed)
  }
  return [...seen.values()]
}

function isDismissReason(value: unknown): value is DismissReason {
  return value === 'not_useful' || value === 'noisy' || value === 'wrong' || value === 'later'
}

/** The current `proactiveDismiss` IPC channel carries only an id; a renderer
 *  that already knows the reason can append `~<reason>` and it is stripped and
 *  honoured here. The proper two-argument channel is parked, as an exact diff,
 *  in tools/redesign-inbox/proactive-ipc.md. */
export function splitDismissReason(id: string): { id: string; reason?: DismissReason } {
  const match = /^(.*)~(not_useful|noisy|wrong|later)$/.exec(id)
  if (match && isDismissReason(match[2])) return { id: match[1], reason: match[2] }
  return { id }
}

export class ProactiveService {
  private config: ServiceConfig = { ...DEFAULT_CONFIG }
  private configLoaded = false
  private attached = false
  private engine: ProactiveEngine
  private activeSelf: ActiveSelfEngine = new ActiveSelfEngine()
  private unsubscribers: Array<() => void> = []

  public getActiveSelf(): ActiveSelfEngine {
    return this.activeSelf
  }

  constructor() {
    this.engine = new ProactiveEngine({
      now: () => Date.now(),
      dir: () => join(root(), 'proactive'),
      workspaces: () => this.watchCandidates(),
      label: workspaceLabel,
      analyzer: async (candidate) => {
        const resolved = await resolveScanRoot(candidate)
        const found = await kubernisEngine.analyzeWorkspace(resolved)
        /* A chat's own folder is a scratch pad, not a project: nobody writes an
         * overview of it, so advice about its notes is only noise. */
        return dirname(candidate) === getPaths().workspaces ? found.filter((insight) => insight.severity === 'warning') : found
      },
      createTaskAndRun: async (insight) => {
        const instruction = (insight.suggestedAction ?? insight.title).trim()
        const objective = [
          instruction,
          '',
          `Why you are being asked to do this: ${insight.description}`,
          insight.workspacePath ? `Folder it is about: ${insight.workspacePath}` : '',
          '',
          'Work in that folder. When you are done, say plainly what you changed and what still needs my decision.'
        ]
          .filter(Boolean)
          .join('\n')
        const task = await store.createTask({
          title: insight.title,
          objective,
          mode: 'cowork',
          permissionMode: store.getPublicSettings().defaultPermissionMode,
          folders: insight.workspacePath ? [insight.workspacePath] : []
        })
        try {
          await agentRuntime.sendMessage({ taskId: task.id, text: objective })
        } catch (error) {
          throw new Error(`The finding was kept, but the work could not be started: ${errorMessage(error)}`, { cause: error })
        }
        return task.id
      },
      taskExists: (taskId) => Boolean(store.getTask(taskId)),
      stopTask: async (taskId) => {
        await agentRuntime.stop(taskId)
      },
      taskIsDone: (taskId) => store.getTask(taskId)?.status === 'done',
      // The one interruption path: the engine has already paid the budget and
      // the quiet-hours check before calling this; the listener registered in
      // `attach()` turns it into a toast. Tests inject their own `notify`.
      notify: (message) => surfacesProactively(message),
      legacyInsightsFile: () => join(root(), 'proactive-insights.json'),
      staleWaiting: { listStale: () => this.listStaleWaiting() },
      scratch: {
        readScratch: () => this.readScratch(),
        getLastRun: (name) => this.scratchLastRunValue(name),
        recordRun: (name, atMs) => this.recordScratchRun(name, atMs)
      },
      dailyBrief: { dueBrief: (nowMs, state) => this.dueBrief(nowMs, state) },
      pendingWake: () => this.pendingWakeCounts(),
      attention: () => this.attentionPosture()
    })
    // The cheap BYOK relevance read is optional by construction: every failure
    // path inside it returns "no opinion", so the rule score stands alone.
    this.engine.setScorer(createBYOKScorer())
  }

  /* ── watcher seams: stale items, scratch checks, the daily brief ──────── */

  /** Tasks parked in `waiting` plus approvals nobody answered yet. The
   *  observer applies the overdue line; this just reads the facts. */
  private async listStaleWaiting(): Promise<StaleWaitingItem[]> {
    const items: StaleWaitingItem[] = []
    try {
      for (const task of store.listTasks()) {
        if (task.status !== 'waiting') continue
        const since = Date.parse(task.updatedAt)
        if (!Number.isFinite(since)) continue
        items.push({ id: task.id, title: task.title, kind: 'task', waitingSinceMs: since })
      }
    } catch {
      /* the store is mid-boot; the next beat reads again */
    }
    try {
      for (const pending of approvals.listPending()) {
        const since = Date.parse(pending.createdAt)
        if (!Number.isFinite(since)) continue
        items.push({ id: pending.id, title: pending.title, kind: 'approval', waitingSinceMs: since })
      }
    } catch {
      /* approvals are optional at this layer; the task half still speaks */
    }
    return items
  }

  /**
   * The attention posture for the wake policy, from the most recent task's
   * mode (the mode the person is actually working in): its daily wake
   * budget, quiet window, digest line, brief hour, and surface
   * (interruption) budget. Falls back to the personal
   * (chat) posture when no task exists yet — the smaller interruption
   * budget is the safer default for an agent still introducing itself.
   */
  private attentionPosture(): {
    budget: number
    quietHours: { start: number; end: number } | null
    digestBelowScore: number
    briefHour: number
    surfaceDailyBudget: number
  } {
    let mode: 'chat' | 'cowork' = 'chat'
    try {
      const tasks = store.listTasks()
      const latest = tasks[0]
      if (latest && (latest.mode === 'chat' || latest.mode === 'cowork')) mode = latest.mode
    } catch {
      /* posture falls back to the personal default */
    }
    const caps = modeCapabilities(mode)
    return {
      budget: caps.proactiveDailyWakes,
      quietHours: caps.quietHours,
      digestBelowScore: caps.digestBelowScore,
      briefHour: caps.briefHour,
      surfaceDailyBudget: caps.surfaceDailyBudget
    }
  }

  /** Cheap counts for the wake policy: pending stale items (urgent when any
   *  is past the overdue line) and how much happened in the last day. */
  private async pendingWakeCounts(): Promise<{
    count: number
    urgent: boolean
    lastDay: number
    score?: number
  }> {
    const now = Date.now()
    const stale = await this.listStaleWaiting()
    let lastDay = stale.length
    try {
      for (const task of store.listTasks()) {
        const updated = Date.parse(task.updatedAt)
        if (Number.isFinite(updated) && now - updated < 86_400_000 && task.status !== 'waiting') lastDay += 1
      }
    } catch {
      /* counts are a hint for the wake gate, never a correctness input */
    }
    let score: number | undefined
    try {
      for (const row of this.engine.listAll()) {
        const seen = Date.parse(row.firstSeenAt)
        if (Number.isFinite(seen) && now - seen < 86_400_000) {
          lastDay += 1
          const rowScore = scoreSignal({ confidence: row.confidence })
          score = score === undefined ? rowScore : Math.max(score, rowScore)
        }
      }
    } catch {
      /* same as above */
    }
    return {
      count: stale.length,
      urgent: stale.some((item) => now - item.waitingSinceMs >= OVERDUE_AFTER_MS),
      lastDay,
      score
    }
  }

  /** The daily brief's lines when — and only when — the wake policy says
   *  the brief is due now. Deterministic: counts and titles, no model. */
  private async dueBrief(
    nowMs: number,
    state: import('./proactive/types').EngineState
  ): Promise<{ lines: string[]; localDay: string } | null> {
    const lines: string[] = []
    try {
      const recent = this.engine
        .listAll()
        .filter((row) => nowMs - Date.parse(row.firstSeenAt) < 86_400_000)
        .slice(0, 5)
      for (const row of recent) lines.push(`New finding: ${row.title}`)
      const tasks = store.listTasks()
      const done = tasks.filter((t) => t.status === 'done' && nowMs - Date.parse(t.updatedAt) < 86_400_000)
      const errored = tasks.filter((t) => t.status === 'error' && nowMs - Date.parse(t.updatedAt) < 86_400_000)
      if (done.length > 0) lines.push(`${done.length} task${done.length === 1 ? '' : 's'} finished in the last day.`)
      if (errored.length > 0) lines.push(`${errored.length} task${errored.length === 1 ? '' : 's'} ended in error in the last day.`)
      const stale = (await this.listStaleWaiting()).filter((i) => nowMs - i.waitingSinceMs >= OVERDUE_AFTER_MS)
      if (stale.length > 0) lines.push(`${stale.length} thing${stale.length === 1 ? ' is' : 's are'} still waiting on a person.`)
    } catch {
      return null
    }
    if (lines.length === 0) return null
    const posture = this.attentionPosture()
    const decision = decideWake({
      nowMs,
      state: {
        enabled: state.level !== 'off',
        dailyBrief: state.dailyBrief,
        briefTimezone: state.briefTimezone,
        lastWakeAt: state.lastWakeAt,
        wakeDay: state.wakeDay,
        wakesOnDay: state.wakesOnDay,
        lastBriefOn: state.lastBriefOn
      },
      pending: { count: 1, urgent: false, lastDay: lines.length },
      budget: posture.budget,
      quietHours: posture.quietHours,
      briefHour: posture.briefHour
    })
    if (!decision.wake || decision.reason !== 'brief') return null
    return { lines, localDay: decision.localDay }
  }

  /* ── the standing-checklist scratch file ──────────────────────────────── */

  private scratchLastRun: Map<string, number> | null = null

  private scratchFile(): string {
    return join(root(), 'proactive', 'scratch.md')
  }

  private scratchStateFile(): string {
    return join(root(), 'proactive', 'scratch-state.json')
  }

  private async ensureScratchLoaded(): Promise<void> {
    if (this.scratchLastRun) return
    const rows = await readJsonTolerant<Record<string, number>>(this.scratchStateFile(), {})
    this.scratchLastRun = new Map(
      Object.entries(rows ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === 'number')
    )
  }

  private scratchLastRunValue(name: string): number | null {
    return this.scratchLastRun?.get(name) ?? null
  }

  private async recordScratchRun(name: string, atMs: number): Promise<void> {
    await this.ensureScratchLoaded()
    this.scratchLastRun?.set(name, atMs)
    await atomicWriteJson(this.scratchStateFile(), Object.fromEntries(this.scratchLastRun ?? []))
  }

  /** Reads the checklist, seeding the guided default on first use. The file
   *  is the person's own: they edit it in their editor, the watcher reads it
   *  on every look. A missing/unreadable file is "no checks", never an error
   *  the person has to debug. */
  private async readScratch(): Promise<string | null> {
    await this.ensureScratchLoaded()
    const file = this.scratchFile()
    try {
      if (!existsSync(file)) {
        const seed = [
          '# Standing checks',
          '',
          'Things you want the watcher to keep an eye on. Edit freely — the',
          'watcher reads this file on every look and raises due checks as',
          'findings you can act on or dismiss. Interval checks run on their',
          'own clock; plain checklist lines run on the watcher cadence.',
          '',
          'tasks:',
          '- name: stale-items',
          '  interval: 2h',
          '  prompt: "Check for tasks and approvals that have waited too long for a person and surface the oldest one."',
          '',
          '- [ ] Anything urgent in the inbox?',
          '- [ ] Any task blocked on a decision from me?',
          ''
        ].join('\n')
        await atomicWriteFile(file, seed)
      }
      return readFileSync(file, 'utf8')
    } catch {
      return null
    }
  }

  /* ── wiring: the two clocks this app already has ────────────────────────── */

  /** Registers on the existing heartbeat + task-event stream, and starts the
   *  engine. Idempotent, because `registerIpc` may run again in a test process
   *  long after the first attach. */
  attach(): void {
    if (this.attached) return
    this.attached = true
    // The single place the app's proactive interruption becomes a toast.
    const onSurfaced = (message: string): void => {
      toast('info', message)
    }
    proactiveEmitter.on('surfaceNotice', onSurfaced)
    this.unsubscribers.push(() => proactiveEmitter.off('surfaceNotice', onSurfaced))
    // The first look should not wait for the next minute boundary (spec T3):
    // start, then wake once, budget-and-gate obeyed like any other look.
    void this.engine
      .start()
      .then(() => this.engine.publish({ kind: 'schedule_tick', key: 'app.boot', cooldownMs: 0 }))
      .catch((error) => console.error('[proactive] engine start failed:', error))

    const onBeat = (event: AutonomousEvent): void => {
      if (event.vector !== 'heartbeat') return
      // Idle-only: with tasks running, events are the trigger, and a beat
      // landing mid-work is no reason to walk the disk.
      const activeTasks = typeof event.payload.activeTasks === 'number' ? event.payload.activeTasks : 0
      if (activeTasks === 0) {
        // Slow Tide: evaluate expired windows in ghost ledger & sweep decayed memories
        try {
          this.activeSelf.runSlowTide({ isIdle: true })
        } catch (error) {
          console.warn('[activeself] slow tide run error:', error)
        }
        // Company wakes ride the same idle beat. Bounded, gated by the kill
        // switch and company budgets, and isolated: a company failure is one
        // log line, never a broken proactive run.
        void runCompanyHeartbeatPass({
          service: companyService(),
          isKilled: () => nomosGate().killState().engaged,
          log: (message, error) => console.warn(`[company] ${message}`, error ?? '')
        }).catch((error) => console.warn('[company] heartbeat pass failed:', error))
      }
      if (activeTasks > 0) return
      this.engine.publish({ kind: 'heartbeat', key: 'beat', cooldownMs: HEARTBEAT_DEBOUNCE_MS })
    }
    selfImpulseAutonomousEngine.on('event', onBeat)
    this.unsubscribers.push(() => selfImpulseAutonomousEngine.off('event', onBeat))

    const offEvents = subscribeTaskEvents((event) => {
      if (event.type !== 'status') return
      const task = store.getTask(event.taskId)
      if (!task) return

      // ActiveSelf Fast Tide outcome feedback
      if (event.status === 'done') {
        this.activeSelf.reportUserOutcome(task.id, {
          actionType: 'task_completion',
          solvedWithoutHelp: true
        })
      } else if (event.status === 'error') {
        this.activeSelf.reportUserOutcome(task.id, {
          actionType: 'task_error',
          encounteredError: true
        })
      }

      this.engine.publish({
        kind: 'task_event',
        key: `task:${task.id}:${event.status}`,
        cooldownMs: 60_000,
        taskId: task.id,
        payload: {
          title: task.title ?? '',
          status: event.status,
          error: event.error ?? '',
          planTotal: task.plan?.length ?? 0,
          planDone: (task.plan ?? []).filter((item) => item.status === "done").length,
          workspacePath: taskWorkspace(task.id)
        }
      })
    })
    this.unsubscribers.push(offEvents)
  }

  detach(): void {
    if (!this.attached) return
    this.attached = false
    this.engine.stop()
    for (const unsubscribe of this.unsubscribers.splice(0)) {
      try {
        unsubscribe()
      } catch {
        // A listener that will not let go is not worth breaking a shutdown over.
      }
    }
  }

  /* ── watch roots: the same boundary the old service enforced ────────────── */

  private watchCandidates(): string[] {
    const out: string[] = []
    const seen = new Set<string>()
    const push = (path: string): void => {
      const key = folderKey(path)
      if (seen.has(key)) return
      seen.add(key)
      out.push(path)
    }
    if (this.config.includeTaskWorkspaces) {
      // Newest work first: an old scratch folder is not worth this run's budget.
      for (const task of store
        .listAllTasks()
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, MAX_TASK_WORKSPACES)) {
        push(taskWorkspace(task.id))
      }
    }
    for (const folder of this.config.folders) push(folder)
    return out.slice(0, MAX_WATCH_ROOTS)
  }

  /* ── config file: folders live here; levels live in the engine state ────── */

  private configFile(): string {
    return join(root(), 'proactive-config.json')
  }

  private async ensureReady(): Promise<void> {
    if (!this.configLoaded) {
      const stored = await readJsonTolerant<Partial<ServiceConfig>>(this.configFile(), {})
      this.config = {
        folders: normalizeFolders(stored.folders),
        includeTaskWorkspaces: stored.includeTaskWorkspaces !== false
      }
      this.configLoaded = true
    }
    // engine.start() is idempotent and awaits the one-time state load, so no
    // door can read a snapshot of an unmigrated engine.
    await this.engine.start()
  }

  /** The shared-type view of the engine state, so the pane keeps working
   *  against the shape it was written for. */
  private configView(): ProactiveConfig {
    const state = this.engine.getState()
    return {
      enabled: state.level !== 'off',
      folders: [...this.config.folders],
      includeTaskWorkspaces: this.config.includeTaskWorkspaces,
      cadenceMinutes: state.cadenceMinutes,
      minSeverity: state.minSeverity,
      dailyBrief: state.dailyBrief,
      briefTimezone: state.briefTimezone
    }
  }

  private watchingView(snapshot: EngineSnapshot): ProactiveWatchState[] {
    return snapshot.watching.map((record) => ({
      path: record.path,
      label: record.label,
      readable: record.readable,
      note: record.note,
      raisedCount: record.raisedCount
    }))
  }

  private snapshotView(snapshot: EngineSnapshot): ProactiveSnapshot {
    const state = snapshot.state
    const now = Date.now()
    const dueIn =
      state.lastLookAt === null
        ? 0
        : Math.max(0, Math.round((state.lastLookAt + state.cadenceMinutes * 60_000 - now) / 60_000))
    const budget = this.engine.budgetView()
    // The extra runtime fields (level, budget, quiet hours, weights, activity)
    // ride through IPC untouched; the pane reads them via a cast until the
    // parked shared-type change lands.
    const status = {
      config: this.configView(),
      attached: this.attached,
      running: snapshot.running,
      lastRunAt: state.lastLookAt === null ? null : new Date(state.lastLookAt).toISOString(),
      lastOutcome: snapshot.lastOutcome as ProactiveRunOutcome | null,
      lastError: snapshot.lastError,
      dueInMinutes: state.level === 'off' ? null : dueIn,
      watching: this.watchingView(snapshot),
      level: state.level,
      quietHours: state.quietHours,
      budget: { spent: budget.spent, limit: budget.limit },
      lastRejected: state.lastRejectedCount ?? 0,
      llmCallsDay: state.llmCallsDay,
      weights: state.weights,
      activity: snapshot.activity.slice(0, 30)
    }
    return {
      insights: snapshot.insights as unknown as ProactiveInsight[],
      status: status as unknown as ProactiveStatus
    }
  }

  /* ── the doors ipc.ts registered ────────────────────────────────────────── */

  async list(): Promise<ProactiveSnapshot> {
    await this.ensureReady()
    return this.snapshotView(this.engine.snapshot())
  }

  /** Look now. Ignores the cadence, never the switch: a paused watcher stays
   *  paused, and the screen says so instead of quietly running anyway. */
  async refresh(): Promise<ProactiveSnapshot> {
    await this.ensureReady()
    await this.engine.lookNow()
    return this.snapshotView(this.engine.snapshot())
  }

  async dismiss(id: string, reason?: DismissReason): Promise<ProactiveInsight | null> {
    await this.ensureReady()
    const parsed = splitDismissReason(String(id ?? ''))
    this.activeSelf.reportUserOutcome(parsed.id, {
      actionType: 'dismiss',
      solvedWithoutHelp: false
    })
    const row = await this.engine.dismiss(parsed.id, reason ?? parsed.reason ?? 'not_useful')
    return row ? ({ ...row } as unknown as ProactiveInsight) : null
  }

  async restore(id: string): Promise<ProactiveInsight | null> {
    await this.ensureReady()
    const row = await this.engine.restore(splitDismissReason(String(id ?? '')).id)
    return row ? ({ ...row } as unknown as ProactiveInsight) : null
  }

  /**
   * Turns the finding into work through the app's real task pipeline: the task
   * is created and run through the same two calls a schedule uses when it
   * fires, so the finding inherits the app's permission gates, its history and
   * its place in the task list rather than a private runner nothing knows
   * about. The engine's `act` owns the bookkeeping; this door keeps the old
   * signature.
   */
  async actNow(id: string): Promise<ProactiveInsight> {
    await this.ensureReady()
    const parsedId = splitDismissReason(String(id ?? '')).id
    this.activeSelf.reportUserOutcome(parsedId, {
      actionType: 'act_now',
      requestedHelpLater: true
    })
    const row = await this.engine.act(parsedId)
    toast('success', `Started "${row.title}".`)
    return { ...row } as unknown as ProactiveInsight
  }

  async setConfig(patch: Partial<ProactiveConfig>): Promise<ProactiveConfig> {
    await this.ensureReady()
    if (patch.folders !== undefined) this.config.folders = normalizeFolders(patch.folders)
    if (patch.includeTaskWorkspaces !== undefined) {
      this.config.includeTaskWorkspaces = patch.includeTaskWorkspaces !== false
    }
    await atomicWriteJson(this.configFile(), this.config)

    if (
      patch.cadenceMinutes !== undefined ||
      patch.minSeverity !== undefined ||
      patch.dailyBrief !== undefined ||
      patch.briefTimezone !== undefined
    ) {
      await this.engine.patchSettings({
        cadenceMinutes: patch.cadenceMinutes,
        minSeverity: patch.minSeverity,
        dailyBrief: patch.dailyBrief,
        briefTimezone: patch.briefTimezone
      })
    }
    if (patch.enabled !== undefined) {
      const state = this.engine.getState()
      if (patch.enabled === false) {
        if (state.level !== 'off') await this.engine.setLevel('off')
      } else if (state.level === 'off') {
        // Turning it back on restores the level the settings still describe,
        // and does not make the person wait for the next beat to notice.
        await this.engine.setLevel(this.engine.deriveLevel())
        this.engine.publish({ kind: 'schedule_tick', key: `wake:${Date.now()}`, cooldownMs: 0 })
      }
    }
    return this.configView()
  }

  /** App-wide wake bridge used by `proactive/bootstrap.ts`: every autonomous
   *  engine pulse the app already emits enters the trigger bus through here
   *  (debounced by key — the bus swallows storms; observers decide relevance). */
  engineWake(input: Parameters<ProactiveEngine['publish']>[0]): void {
    this.engine.publish(input)
  }

  /* ── the engine facade (exactly these four names) ───────────────────────── */

  /** The proposal inbox: what the engine has finished producing and the person
   *  has not decided yet. */
  getPendingInsights(): ProactiveInsight[] {
    return this.engine.getPendingInsights() as unknown as ProactiveInsight[]
  }

  /** Activity-log view for the pending `proactiveLog` channel. */
  activityLog(limit = 100): ReturnType<ProactiveEngine['activityLog']> {
    return this.engine.activityLog(limit)
  }

  setLevel(level: ProactiveLevel): Promise<ProactiveConfig> {
    return this.engine.setLevel(level).then(() => this.configView())
  }

  /* Two more doors exist on the engine and wait for the parked IPC channels
   * (tools/redesign-inbox/proactive-ipc.md). Until then they are reachable
   * from main and tests, which is honest: the pane shows the live values from
   * the snapshot rather than offering controls that go nowhere. */
  setQuietHours(quiet: { start: number; end: number } | null): Promise<ProactiveConfig> {
    return this.engine.setQuietHours(quiet ?? null).then(() => this.configView())
  }

  setBudgetPerDay(limit: number | null): Promise<ProactiveConfig> {
    return this.engine.setBudgetPerDay(limit).then(() => this.configView())
  }
}

/** `getPaths()` needs the app's data folder, which does not exist until Electron
 *  has booted — so it is read per call, never at module scope. Tests and the
 *  pre-boot window are the two places that notice.
 *
 *  The fallback is the OS temp directory, not `process.cwd()`. Under vitest the
 *  working directory is the repo root, so a cwd fallback wrote `proactive/`
 *  (state.json, insights.json, activity.json) into the source tree on every run. */
function root(): string {
  try {
    return getPaths().root || dataFallbackDir()
  } catch {
    return dataFallbackDir()
  }
}

export const proactiveService = new ProactiveService()
export const activeSelfEngine = proactiveService.getActiveSelf()

/* The app-wide agent label, the durable journal line for every engine decision,
 * and the rename broadcast live in `./proactive/bootstrap.ts`
 * (`attachProactiveEngine`), so this wiring cannot drag an import cycle into
 * the engine itself. */
