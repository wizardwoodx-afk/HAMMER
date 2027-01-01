/**
 * Observers turn triggers into typed hypotheses (`InsightCandidate`).
 *
 * An observer never interrupts, never persists, and never decides worth on its
 * own — it only reports what it saw, with evidence and a confidence the gate
 * can discount. Each one carries its own origin id so the feedback loop can
 * learn which of them the person actually finds useful.
 *
 * The workspace observer is deliberately not a re-implementation of the folder
 * rules: it wraps the shipped `kubernisEngine.analyzeWorkspace` through an
 * injected analyzer, so the detection logic the app already had stays the
 * single source of findings, and the engine adds the machinery around it
 * (evidence, confidence, triggers) that detection was missing.
 */
import type { KubernisInsight } from '@shared/types'
import { HEARTBEAT_DEBOUNCE_MS } from './constants'
import { OVERDUE_AFTER_MS } from './watcherPolicy'
import type { EngineState, InsightCandidate, TriggerEvent, WatchRecord } from './types'

export interface ObservationResult {
  candidates: InsightCandidate[]
  /** Per-root read outcomes, when this observer looked at folders. An empty
   *  array means "looked at nothing because the watch list is empty", which is
   *  different from `undefined` = "no folder was examined at all". */
  watch?: WatchRecord[]
  /** True only when this result came from an actual disk walk. The engine
   *  moves its cadence clock on this, never on a skipped wake — otherwise a
   *  heartbeat that arrives inside the cadence would push the next look out
   *  and the watcher would starve its own timer. */
  looked?: boolean
}

export interface ObserverContext {
  now: () => number
  /** Watch roots, already boundary-resolved by the service. */
  workspaces: () => string[]
  /** Epoch ms of the last completed look, for cadence decisions. */
  lastLookAt: number | null
  cadenceMs: number
  label: (path: string) => string
  /** Read-only snapshot of engine state for observers whose rules need it
   *  (the daily brief's due-ness, above all). Never mutate it. */
  engineState?: EngineState
}

export interface Observer {
  id: string
  onTrigger(event: TriggerEvent, ctx: ObserverContext): Promise<ObservationResult> | ObservationResult
}

/** What an injected analyzer must return: the shipped engine's own findings. */
export type WorkspaceAnalyzer = (path: string) => Promise<KubernisInsight[]>

/**
 * Folder observations: missing docs, unlinked notes, untested packages — the
 * rules the app already had. Cadence-gated against the heartbeat and the
 * schedule; a file-change wake re-looks only the folder that moved.
 */
export function createWorkspaceObserver(analyze: WorkspaceAnalyzer): Observer {
  return {
    id: 'workspace',
    async onTrigger(event, ctx): Promise<ObservationResult> {
      // Folder walks answer folder wakes only. A task event is not a reason to
      // re-read every watched disk.
      if (event.kind !== 'heartbeat' && event.kind !== 'schedule_tick' && event.kind !== 'file_change') {
        return { candidates: [] }
      }
      const forced = event.payload?.force === 'true'
      if (!forced && (event.kind === 'heartbeat' || event.kind === 'schedule_tick')) {
        const sinceLast = ctx.lastLookAt === null ? Number.POSITIVE_INFINITY : ctx.now() - ctx.lastLookAt
        // A beat that lands inside the cadence is not a look. This is the
        // bounded-fallback half of "event-first, heartbeat-bounded".
        if (sinceLast < Math.max(ctx.cadenceMs, HEARTBEAT_DEBOUNCE_MS)) {
          return { candidates: [] }
        }
      }

      const targets =
        event.kind === 'file_change' && event.workspacePath
          ? [event.workspacePath]
          : ctx.workspaces().slice(0, 16)

      const candidates: InsightCandidate[] = []
      const watch: WatchRecord[] = []
      for (const path of targets) {
        const record: WatchRecord = { path, label: ctx.label(path), readable: true, raisedCount: 0 }
        try {
          const found = await analyze(path)
          for (const insight of found) {
            candidates.push({
              origin: 'workspace',
              title: insight.title,
              description: insight.description,
              severity: insight.severity,
              // The shipped rules are exact checks over files it really read;
              // that is worth more than a hunch, less than the person's words.
              confidence: insight.severity === 'warning' ? 0.8 : 0.6,
              suggestedAction: insight.suggestedAction,
              sourceFile: insight.sourceFile,
              workspacePath: path,
              workspaceLabel: ctx.label(path),
              evidence: [
                {
                  kind: 'scan',
                  detail: `Seen while reading ${ctx.label(path)}${insight.sourceFile ? ` (${insight.sourceFile})` : ''}.`,
                  ref: insight.sourceFile ? `${path}|${insight.sourceFile}` : path
                }
              ],
              triggerId: event.id,
              triggerKind: event.kind
            })
            record.raisedCount += 1
          }
        } catch (error) {
          // A folder that cannot be read says so; it never reports "all clear".
          record.readable = false
          record.note = error instanceof Error ? error.message : String(error)
        }
        watch.push(record)
      }
      return { candidates, watch, looked: true }
    }
  }
}

/** Minimal task facts the service puts on a task_event trigger payload. */
export interface TaskFacts {
  taskId: string
  title: string
  status: string
  error?: string
  planTotal?: number
  planDone?: number
  workspacePath?: string
}

function factsFrom(event: TriggerEvent): TaskFacts | null {
  const payload = event.payload as unknown as Partial<TaskFacts>
  if (!event.taskId || typeof payload.title !== 'string' || typeof payload.status !== 'string') return null
  return {
    taskId: event.taskId,
    title: payload.title,
    status: payload.status,
    error: typeof payload.error === 'string' ? payload.error : undefined,
    planTotal: typeof payload.planTotal === 'number' ? payload.planTotal : undefined,
    planDone: typeof payload.planDone === 'number' ? payload.planDone : undefined,
    workspacePath: typeof payload.workspacePath === 'string' ? payload.workspacePath : event.workspacePath
  }
}

/**
 * Work-lifecycle observations. This is the event-first trigger the whole
 * design prefers: the task itself telling the engine something just happened,
 * not a watcher guessing from disk state.
 *
 * Two findings only, both boundary events (Horvitz: interrupt at task
 * boundaries, not mid-flight): a task that ended in error, and a task that
 * finished while its own plan still had open items.
 */
export function createTaskObserver(): Observer {
  return {
    id: 'task-lifecycle',
    onTrigger(event, ctx): ObservationResult {
      if (event.kind !== 'task_event') return { candidates: [] }
      const facts = factsFrom(event)
      if (!facts) return { candidates: [] }
      const workspacePath = facts.workspacePath ?? ''
      const out: InsightCandidate[] = []

      if (facts.status === 'error') {
        out.push({
          origin: 'task-lifecycle',
          title: `"${facts.title}" ended in error`,
          description: facts.error
            ? `The run stopped with: ${facts.error.slice(0, 400)}`
            : 'The run stopped with an error and nothing was said about why.',
          severity: 'warning',
          confidence: 0.85,
          suggestedAction: 'Open the failed run, find what broke, and finish the job.',
          workspacePath,
          workspaceLabel: ctx.label(workspacePath),
          evidence: [{ kind: 'task', detail: `Task ${facts.taskId} reached status "error".`, ref: facts.taskId }],
          triggerId: event.id,
          triggerKind: event.kind,
          taskId: facts.taskId
        })
      }

      if (facts.status === 'done' && typeof facts.planTotal === 'number' && typeof facts.planDone === 'number') {
        const open = facts.planTotal - facts.planDone
        if (open > 0) {
          out.push({
            origin: 'task-lifecycle',
            title: `"${facts.title}" finished with ${open} plan item${open === 1 ? '' : 's'} still open`,
            description: `The task says done, but ${open} of its ${facts.planTotal} plan items were never closed. Either they were silently skipped or "done" was too generous.`,
            severity: 'suggestion',
            confidence: 0.65,
            suggestedAction: 'Check the open plan items and either finish them or cross them off with a reason.',
            workspacePath,
            workspaceLabel: ctx.label(workspacePath),
            evidence: [
              {
                kind: 'task',
                detail: `planDone ${facts.planDone}/${facts.planTotal} at completion.`,
                ref: facts.taskId
              }
            ],
            triggerId: event.id,
            triggerKind: event.kind,
            taskId: facts.taskId
          })
        }
      }

      return { candidates: out }
    }
  }
}

/* ── stale-waiting observer ────────────────────────────────────────────────
   Things that have been waiting on a person too long: tasks parked in
   `waiting`, approval questions nobody answered. One candidate per item,
   ever (the fingerprint is the entity id, so the same stale item never
   re-raises while open; dismissing it teaches the gate, as always). */

/** One thing waiting on a person, as the service reads it from the store. */
export interface StaleWaitingItem {
  id: string
  title: string
  kind: 'task' | 'approval'
  waitingSinceMs: number
  workspacePath?: string
}

export interface StaleWaitingDeps {
  /** Items already past the overdue line; the observer trusts this list. */
  listStale: () => Promise<StaleWaitingItem[]>
}

export function createStaleWaitingObserver(deps: StaleWaitingDeps): Observer {
  return {
    id: 'stale-waiting',
    async onTrigger(event, ctx): Promise<ObservationResult> {
      if (event.kind !== 'heartbeat' && event.kind !== 'schedule_tick') return { candidates: [] }
      const items = await deps.listStale().catch(() => [])
      const now = ctx.now()
      const candidates: InsightCandidate[] = []
      for (const item of items) {
        if (now - item.waitingSinceMs < OVERDUE_AFTER_MS) continue
        const hours = Math.max(1, Math.round((now - item.waitingSinceMs) / 3_600_000))
        candidates.push({
          origin: 'stale-waiting',
          title:
            item.kind === 'approval'
              ? `An approval has waited ${hours}h for your answer`
              : `"${item.title}" has waited ${hours}h for a person`,
          description:
            item.kind === 'approval'
              ? `“${item.title}” is still unanswered. Nothing tied to it can move until someone decides.`
              : `This task is parked waiting for a person and nothing has moved in ${hours} hours.`,
          severity: 'warning',
          confidence: 0.9,
          suggestedAction:
            item.kind === 'approval'
              ? 'Open the pending approval, decide it, and unblock the work.'
              : 'Open the waiting task, answer what it needs, and let it continue.',
          workspacePath: item.workspacePath ?? '',
          workspaceLabel: ctx.label(item.workspacePath ?? ''),
          evidence: [
            {
              kind: item.kind,
              detail: `Waiting since ${new Date(item.waitingSinceMs).toISOString()}.`,
              ref: item.id
            }
          ],
          triggerId: event.id,
          triggerKind: event.kind,
          taskId: item.kind === 'task' ? item.id : undefined
        })
      }
      return { candidates, looked: candidates.length > 0 }
    }
  }
}

/* ── scratch checklist observer ────────────────────────────────────────────
   The person's own standing checks, in a markdown file the watcher reads
   every look (`data/proactive/scratch.md`, seeded with guidance on first
   run). Two shapes:
     - a `tasks:` block of named interval checks:
         tasks:
         - name: inbox-triage
           interval: 30m
           prompt: "Check for urgent unread mail."
     - plain checklist lines (`- [ ] ...`) checked on the engine cadence.
   Due checks become candidates with the prompt as the suggested action;
   the last-run map (persisted by the service) makes intervals honest
   across restarts. The agent may append its own checks to the file —
   that is the point of a scratchpad the person can also edit. */

export interface ScratchTask {
  name: string
  /** null = every look (checklist lines). */
  intervalMs: number | null
  prompt: string
}

export function parseIntervalMs(raw: string): number | null {
  const match = /^(\d+)\s*(m|min|mins|h|hr|hrs|d)$/i.exec(raw.trim())
  if (!match) return null
  const n = Number.parseInt(match[1] ?? '0', 10)
  if (!Number.isFinite(n) || n <= 0) return null
  const unit = (match[2] ?? 'm').toLowerCase()
  return n * (unit === 'd' ? 86_400_000 : unit.startsWith('h') ? 3_600_000 : 60_000)
}

export function parseScratchTasks(text: string): ScratchTask[] {
  const tasks: ScratchTask[] = []
  const lines = text.split(/\r?\n/)
  let inBlock = false
  let current: { name?: string; intervalMs: number | null; prompt?: string } | null = null
  const flush = () => {
    if (current?.name && current.prompt) {
      tasks.push({ name: current.name, intervalMs: current.intervalMs, prompt: current.prompt })
    }
    current = null
  }
  for (const raw of lines) {
    const line = raw.trimEnd()
    if (!inBlock) {
      if (/^tasks:\s*$/.test(line.trim())) inBlock = true
      continue
    }
    const item = /^-\s+name:\s*(.+)$/.exec(line.trim())
    if (item) {
      flush()
      current = { name: item[1]!.trim(), intervalMs: null }
      continue
    }
    const interval = /^\s+interval:\s*(.+)$/.exec(line)
    if (interval && current) {
      current.intervalMs = parseIntervalMs(interval[1]!.trim())
      continue
    }
    const prompt = /^\s+prompt:\s*"?(.+?)"?\s*$/.exec(line)
    if (prompt && current) {
      current.prompt = prompt[1]!.trim()
      continue
    }
    if (/^\S/.test(line) && line.trim() !== '') {
      // left the block (a heading or prose); checklist lines below still parse
      flush()
      inBlock = false
    }
  }
  flush()
  if (tasks.length === 0) {
    // Plain checklist fallback: `- [ ] text` lines, checked every look.
    for (const raw of lines) {
      const item = /^-\s*\[[ xX]?\]\s+(.+)$/.exec(raw.trim())
      if (item) {
        const prompt = item[1]!.trim()
        tasks.push({ name: prompt.slice(0, 48), intervalMs: null, prompt })
      }
    }
  }
  return tasks
}

/** The tasks due at `nowMs` given each one's last run (null = never). */
export function dueScratchTasks(
  tasks: readonly ScratchTask[],
  lastRun: ReadonlyMap<string, number>,
  nowMs: number
): ScratchTask[] {
  return tasks.filter((task) => {
    const last = lastRun.get(task.name)
    if (last === undefined) return true
    if (task.intervalMs === null) return false
    return nowMs - last >= task.intervalMs
  })
}

export interface ScratchDeps {
  readScratch: () => Promise<string | null>
  getLastRun: (name: string) => number | null
  recordRun: (name: string, atMs: number) => Promise<void>
}

export function createScratchObserver(deps: ScratchDeps): Observer {
  return {
    id: 'scratch',
    async onTrigger(event, ctx): Promise<ObservationResult> {
      if (event.kind !== 'heartbeat' && event.kind !== 'schedule_tick') return { candidates: [] }
      const text = await deps.readScratch().catch(() => null)
      if (!text) return { candidates: [] }
      const tasks = parseScratchTasks(text)
      if (tasks.length === 0) return { candidates: [] }
      const now = ctx.now()
      const lastRuns = new Map<string, number>()
      for (const task of tasks) {
        const last = deps.getLastRun(task.name)
        if (last !== null) lastRuns.set(task.name, last)
      }
      // Interval-less checklist lines run on the cadence, not every beat:
      // treat a missing last-run as due once, then gate on cadenceMs.
      const bounded = tasks.map((t) =>
        t.intervalMs === null ? { ...t, intervalMs: ctx.cadenceMs } : t
      )
      const due = dueScratchTasks(bounded, lastRuns, now)
      const candidates: InsightCandidate[] = []
      for (const task of due) {
        await deps.recordRun(task.name, now).catch(() => undefined)
        candidates.push({
          origin: 'scratch',
          title: `Standing check: ${task.name}`,
          description: task.prompt,
          severity: 'suggestion',
          confidence: 0.7,
          suggestedAction: task.prompt,
          workspacePath: '',
          workspaceLabel: 'Standing checks',
          evidence: [{ kind: 'scratch', detail: `From your standing checklist (${task.name}).`, ref: task.name }],
          triggerId: event.id,
          triggerKind: event.kind
        })
      }
      return { candidates, looked: candidates.length > 0 }
    }
  }
}

/* ── daily brief observer ──────────────────────────────────────────────────
   One short brief a day at the configured hour, only on days something
   happened. The service decides due-ness (it owns the activity data); this
   observer just turns a due brief into one candidate, marked with the
   local day it belongs to so the engine can stamp `lastBriefOn`. */

export interface DailyBriefDeps {
  /** Lines for today's brief when due at `nowMs`, else null. */
  dueBrief: (
    nowMs: number,
    state: EngineState
  ) => Promise<{ lines: string[]; localDay: string } | null>
}

export function createDailyBriefObserver(deps: DailyBriefDeps): Observer {
  return {
    id: 'daily-brief',
    async onTrigger(event, ctx): Promise<ObservationResult> {
      if (event.kind !== 'heartbeat' && event.kind !== 'schedule_tick') return { candidates: [] }
      if (!ctx.engineState) return { candidates: [] }
      const due = await deps.dueBrief(ctx.now(), ctx.engineState).catch(() => null)
      if (!due || due.lines.length === 0) return { candidates: [] }
      return {
        candidates: [
          {
            origin: 'daily-brief',
            title: 'Today’s brief',
            description: due.lines.join('\n'),
            severity: 'info',
            confidence: 1,
            suggestedAction: `Give me a short spoken summary of today based on this: ${due.lines.join('; ')}`,
            workspacePath: '',
            workspaceLabel: 'Today',
            evidence: [{ kind: 'brief', detail: `Daily brief for ${due.localDay}.`, ref: due.localDay }],
            triggerId: event.id,
            triggerKind: event.kind,
            briefDay: due.localDay
          }
        ],
        looked: true
      }
    }
  }
}
