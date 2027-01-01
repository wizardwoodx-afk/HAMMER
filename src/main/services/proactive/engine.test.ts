import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { KubernisInsight } from '@shared/types'
import { ProactiveEngine, proactiveEmitter, surfacesProactively, type EngineDeps } from './engine'
import { ProactivePersistence } from './persist'
import type { DismissReason, InsightRecord, ProactiveLevel } from './types'

const T0 = Date.parse('2026-11-03T12:00:00') // local; quiet-window math below uses getHours()

const dirs: string[] = []

async function freshDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'si-proactive-engine-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function kubernis(id: string, title: string, severity: KubernisInsight['severity'], extra: Partial<KubernisInsight> = {}): KubernisInsight {
  return {
    id,
    title,
    description: `${title} — detail as found by the scanner.`,
    severity,
    suggestedAction: `Fix: ${title}`,
    timestamp: new Date(T0).toISOString(),
    ...extra
  }
}

const WARN = kubernis('k1', 'No Test Script Defined', 'warning', { sourceFile: 'package.json' })
const SUGGEST = kubernis('k2', 'Missing Project Documentation', 'suggestion')

interface Harness {
  engine: ProactiveEngine
  dir: string
  clock: { now: () => number; advance: (ms: number) => void }
  notes: string[]
  setInsights: (next: KubernisInsight[]) => void
  scanCount: () => number
  /** A quiet window that definitely covers the fake clock's current hour. */
  quietNow: () => { start: number; end: number }
  /** Build a second engine over the same folder — the app-restart scenario. */
  reengine: (level?: ProactiveLevel) => Promise<ProactiveEngine>
}

async function harness(overrides: { level?: ProactiveLevel; legacy?: boolean; notify?: EngineDeps['notify'] } = {}): Promise<Harness> {
  const dir = await freshDir()
  let current: KubernisInsight[] = [WARN, SUGGEST]
  let scans = 0
  let actedCounter = 0
  const notes: string[] = []
  const legacyFile = join(dir, 'legacy-flat.json')
  const clock = (() => {
    let t = T0
    return { now: () => t, advance: (ms: number) => { t += ms } }
  })()

  const baseDeps = (): EngineDeps => ({
    now: clock.now,
    dir: () => dir,
    workspaces: () => ['D:/watched/folder'],
    label: (path) => path.split(/[\\/]/).pop() ?? path,
    analyzer: async () => {
      scans += 1
      return current
    },
    createTaskAndRun: async () => {
      actedCounter += 1
      return `task_${actedCounter}`
    },
    taskExists: () => true,
    notify: overrides.notify ?? ((message) => notes.push(message)),
    legacyInsightsFile: () => legacyFile
  })

  if (overrides.legacy) {
    await writeFile(
      legacyFile,
      JSON.stringify([
        {
          id: 'ins_legacy1',
          title: 'Old dismissed finding',
          description: 'carried over',
          severity: 'warning',
          timestamp: new Date(T0 - 86_400_000).toISOString(),
          workspacePath: 'D:/watched/folder',
          workspaceLabel: 'folder',
          fingerprint: 'fp_legacy1',
          status: 'dismissed',
          firstSeenAt: new Date(T0 - 86_400_000).toISOString(),
          lastSeenAt: new Date(T0 - 86_400_000).toISOString()
        }
      ]),
      'utf8'
    )
  }

  const engine = new ProactiveEngine(baseDeps())
  await engine.start()
  await engine.setLevel(overrides.level ?? 'balanced')
  return {
    engine,
    dir,
    clock,
    notes,
    setInsights: (next) => {
      current = next
    },
    scanCount: () => scans,
    quietNow: () => {
      const hour = new Date(clock.now()).getHours()
      return { start: hour, end: (hour + 1) % 24 }
    },
    reengine: async (level) => {
      const next = new ProactiveEngine(baseDeps())
      await next.start()
      if (level) await next.setLevel(level)
      return next
    }
  }
}

function only<T>(list: T[]): T {
  expect(list).toHaveLength(1)
  return list[0]
}

function findRow(engine: ProactiveEngine, title: string): InsightRecord {
  const row = engine.listAll().find((item) => item.title === title)
  if (!row) throw new Error(`no insight titled "${title}"`)
  return row
}

describe('proactive engine: a look raises, persists, and surfaces once', () => {
  it('raises findings, writes the three files, and batches one toast', async () => {
    const h = await harness()
    const result = await h.engine.lookNow()
    expect(result.raised).toBe(2)
    expect(result.outcome).toBe('ok')
    expect(h.engine.getPendingInsights()).toHaveLength(2)
    expect(h.notes).toHaveLength(1) // batched, not one per finding

    // Durable through the on-disk files, not just memory.
    const store = new ProactivePersistence(() => h.dir)
    expect((await store.loadInsights()).length).toBe(2)
    expect((await store.loadActivity()).length).toBeGreaterThan(0)
    expect((await store.loadState(h.clock.now())).level).toBe('balanced')
  })

  it('keeps activity records separate from human-readable surface notices', async () => {
    const activity: unknown[] = []
    const notices: unknown[] = []
    const onActivity = (entry: unknown): void => { activity.push(entry) }
    const onNotice = (message: unknown): void => { notices.push(message) }
    proactiveEmitter.on('surfaced', onActivity)
    proactiveEmitter.on('surfaceNotice', onNotice)
    try {
      const h = await harness({ notify: surfacesProactively })
      await h.engine.lookNow()
      expect(notices).toEqual(['SelfImpulse found 2 things worth a look.'])
      expect(activity.filter((entry) => (entry as { kind?: string }).kind === 'surfaced')).toHaveLength(2)
      expect(activity.every((entry) => typeof entry === 'object')).toBe(true)
    } finally {
      proactiveEmitter.off('surfaced', onActivity)
      proactiveEmitter.off('surfaceNotice', onNotice)
    }
  })

  it('the second look refreshes "still true" instead of re-raising', async () => {
    const h = await harness()
    await h.engine.lookNow()
    const before = h.engine.listAll()
    const again = await h.engine.lookNow()
    expect(again.raised).toBe(0)
    expect(again.refreshed).toBe(2)
    expect(h.engine.listAll()).toHaveLength(before.length)
    expect(h.notes).toHaveLength(1) // no second toast for a standing finding
  })

  it('heartbeat wakes inside the cadence do not walk the disk; later ones do', async () => {
    const h = await harness()
    await h.engine.lookNow()
    const scansAfterLook = h.scanCount()
    h.clock.advance(10 * 60_000)
    h.engine.publish({ kind: 'heartbeat', key: 'beat', cooldownMs: 5_000 })
    await h.engine.flushCycles()
    expect(h.scanCount()).toBe(scansAfterLook) // cadence swallowed it; no starve loop either

    h.clock.advance(21 * 60_000) // 31 min since the last real walk
    h.engine.publish({ kind: 'heartbeat', key: 'beat', cooldownMs: 5_000 })
    await h.engine.flushCycles()
    expect(h.scanCount()).toBe(scansAfterLook + 1)
  })
})

describe('proactive engine: budget and quiet hours gate the interruption, not the inbox', () => {
  it('quiet hours queue the finding without toasting', async () => {
    const h = await harness()
    await h.engine.setQuietHours(h.quietNow())
    const result = await h.engine.lookNow()
    expect(result.raised).toBe(2)
    expect(result.surfaced).toBe(false)
    expect(h.notes).toHaveLength(0)
    expect(h.engine.getPendingInsights()).toHaveLength(2) // the inbox is still complete
    expect(h.engine.listAll().every((row) => row.surfaced === false)).toBe(true)
  })

  it('a spent daily allowance queues instead of interrupting', async () => {
    const h = await harness()
    await h.engine.setBudgetPerDay(0)
    const result = await h.engine.lookNow()
    expect(result.raised).toBe(2)
    expect(result.surfaced).toBe(false)
    expect(h.notes).toHaveLength(0)
  })

  it('surfaces at most the level allowance in one day (balanced = 3)', async () => {
    const h = await harness()
    for (let look = 0; look < 5; look += 1) {
      h.setInsights([kubernis(`k${look}`, `Fresh finding ${look}`, 'warning')])
      h.clock.advance(31 * 60_000)
      h.engine.publish({ kind: 'schedule_tick', key: 'sched', cooldownMs: 0 })
      await h.engine.flushCycles()
    }
    expect(h.notes).toHaveLength(3) // the last two looks queued
    expect(h.engine.getPendingInsights()).toHaveLength(5) // ...with all five findings in the inbox
  })
})

describe('proactive engine: dismiss, learn, undo', () => {
  it('dismiss costs the observer trust and the finding stays said', async () => {
    const h = await harness()
    await h.engine.lookNow()
    const row = findRow(h.engine, 'No Test Script Defined')
    const dismissed = await h.engine.dismiss(row.id, 'wrong')
    expect(dismissed?.status).toBe('dismissed')
    expect(dismissed?.dismissReason).toBe('wrong')
    expect(h.engine.getState().weights.workspace).toBeLessThan(1)

    const again = await h.engine.lookNow()
    expect(again.raised).toBe(0)
    const still = findRow(h.engine, 'No Test Script Defined')
    expect(still.status).toBe('dismissed')
  })

  it('restore undoes the dismissal and partially relieves the penalty', async () => {
    const h = await harness()
    await h.engine.lookNow()
    const row = findRow(h.engine, 'Missing Project Documentation')
    await h.engine.dismiss(row.id, 'noisy')
    const penalized = h.engine.getState().weights.workspace
    const restored = await h.engine.restore(row.id)
    expect(restored?.status).toBe('open')
    expect(restored?.undoneFrom).toBe('dismissed')
    expect(restored?.dismissReason).toBeUndefined()
    expect(h.engine.getState().weights.workspace).toBeGreaterThan(penalized)
    const kinds = h.engine.listActivity().map((entry) => entry.kind)
    expect(kinds).toContain('restored')
    expect(kinds).toContain('dismissed')
    expect(kinds).toContain('raised')
  })

  it('weights are clamped: repeated noise quiets an origin but never to zero', async () => {
    const h = await harness()
    await h.engine.lookNow()
    const rows = h.engine.listAll()
    const reasons: DismissReason[] = ['noisy', 'noisy', 'noisy', 'noisy', 'noisy', 'noisy', 'noisy', 'noisy']
    for (const [i, reason] of reasons.entries()) {
      await h.engine.dismiss(rows[i % rows.length].id, reason)
    }
    const weight = h.engine.getState().weights.workspace
    expect(weight).toBeGreaterThanOrEqual(0.2)
    expect(weight).toBeLessThan(0.75)
  })

  it('act starts work once; undo without a stop door reopens honestly and says so', async () => {
    const h = await harness()
    await h.engine.lookNow()
    const row = findRow(h.engine, 'No Test Script Defined')
    const acted = await h.engine.act(row.id)
    expect(acted.status).toBe('acted')
    expect(acted.taskId).toBe('task_1')

    const second = await h.engine.act(row.id) // second click must not start a second task
    expect(second.taskId).toBe('task_1')
    expect(h.engine.getState().weights.workspace).toBeGreaterThan(1) // acting rewarded the origin

    const reopened = await h.engine.restore(row.id)
    expect(reopened?.status).toBe('open')
    expect(reopened?.undoneFrom).toBe('acted')
    const undoEntry = h.engine.listActivity().find((entry) => entry.kind === 'undo')
    expect(undoEntry?.detail).toMatch(/no door to stop/i)
  })

  it('undo of an act stops the live task through the injected app stop path', async () => {
    const dir = await freshDir()
    const stopped: string[] = []
    const engine = new ProactiveEngine({
      now: () => T0,
      dir: () => dir,
      workspaces: () => ['D:/watched/folder'],
      analyzer: async () => [WARN],
      createTaskAndRun: async () => 'task_live',
      taskExists: () => true,
      stopTask: async (taskId) => {
        stopped.push(taskId)
      },
      taskIsDone: () => false
    })
    await engine.start()
    await engine.lookNow()
    const row = engine.listAll()[0]
    await engine.act(row.id)
    const reopened = await engine.restore(row.id)
    expect(stopped).toEqual(['task_live'])
    expect(reopened?.taskId).toBeUndefined()
    expect(reopened?.status).toBe('open')
    const undoEntry = engine.listActivity().find((entry) => entry.kind === 'undo')
    expect(undoEntry?.detail).toMatch(/was stopped/i)
  })

  it('undo of an act on a finished task refuses to pretend it rolled back the work', async () => {
    const dir = await freshDir()
    const engine = new ProactiveEngine({
      now: () => T0,
      dir: () => dir,
      workspaces: () => ['D:/watched/folder'],
      analyzer: async () => [WARN],
      createTaskAndRun: async () => 'task_done',
      taskExists: () => true,
      stopTask: async () => {
        throw new Error('should not be called')
      },
      taskIsDone: () => true
    })
    await engine.start()
    await engine.lookNow()
    const row = engine.listAll()[0]
    await engine.act(row.id)
    const reopened = await engine.restore(row.id)
    expect(reopened?.status).toBe('open')
    const undoEntry = engine.listActivity().find((entry) => entry.kind === 'undo')
    expect(undoEntry?.detail).toMatch(/Snapshots/)
  })

  it('an undoable action history is in the activity log for the pane', async () => {
    const h = await harness()
    await h.engine.lookNow()
    const pending = h.engine.getPendingInsights()
    expect(pending).toHaveLength(2)
    await h.engine.dismiss(pending[0].id)
    expect(h.engine.getPendingInsights()).toHaveLength(1)
    const last = h.engine.listActivity()[0]
    expect(last.kind).toBe('dismissed')
    expect(last.insightId).toBe(pending[0].id)
  })
})

describe('proactive engine: events, restart, migration', () => {
  it('a task error raises a task-boundary finding, not a folder finding', async () => {
    const h = await harness()
    h.engine.publish({
      kind: 'task_event',
      taskId: 'task_9',
      key: 'task:task_9:error',
      cooldownMs: 60_000,
      payload: { title: 'Wire the phase-2 tests', status: 'error', error: 'ENOENT: index.ts', planTotal: 3, planDone: 1 }
    })
    await h.engine.flushCycles()
    const row = only(h.engine.getPendingInsights())
    expect(row.origin).toBe('task-lifecycle')
    expect(row.severity).toBe('warning')
    expect(row.evidence[0].kind).toBe('task')
    expect(row.triggerKind).toBe('task_event')
  })

  it('a finished task with open plan items raises a suggestion', async () => {
    const h = await harness()
    h.engine.publish({
      kind: 'task_event',
      taskId: 'task_8',
      key: 'task:task_8:done',
      cooldownMs: 60_000,
      payload: { title: 'Ship the pane', status: 'done', planTotal: 4, planDone: 2 }
    })
    await h.engine.flushCycles()
    const row = only(h.engine.getPendingInsights())
    expect(row.origin).toBe('task-lifecycle')
    expect(row.severity).toBe('suggestion')
    expect(row.title).toMatch(/2 plan items still open/)
  })

  it('a done task whose plan is closed says nothing — silence is a valid outcome', async () => {
    const h = await harness()
    h.engine.publish({
      kind: 'task_event',
      taskId: 'task_7',
      key: 'task:task_7:done',
      cooldownMs: 60_000,
      payload: { title: 'Clean finish', status: 'done', planTotal: 2, planDone: 2 }
    })
    await h.engine.flushCycles()
    expect(h.engine.getPendingInsights()).toHaveLength(0)
  })

  it('level off: no look runs at all', async () => {
    const h = await harness()
    await h.engine.setLevel('off')
    const result = await h.engine.lookNow()
    expect(result.raised).toBe(0)
    h.engine.publish({ kind: 'heartbeat', key: 'beat-off', cooldownMs: 0 })
    await h.engine.flushCycles()
    expect(h.scanCount()).toBe(0)
    expect(h.engine.getState().level).toBe('off')
  })

  it('state survives a restart: a new engine reloads rows and weights from disk', async () => {
    const h = await harness()
    await h.engine.lookNow()
    const row = findRow(h.engine, 'Missing Project Documentation')
    await h.engine.dismiss(row.id, 'later')
    const weight = h.engine.getState().weights.workspace

    const reopened = await h.reengine()
    const reloaded = reopened.listAll()
    expect(reloaded).toHaveLength(2)
    expect(reloaded.find((item) => item.title === 'Missing Project Documentation')?.status).toBe('dismissed')
    expect(reopened.getState().weights.workspace).toBe(weight)
    const result = await reopened.lookNow()
    expect(result.raised).toBe(0) // the dismissed one is not re-raised
    expect(reopened.getPendingInsights()).toHaveLength(1)
  })

  it('legacy flat-file rows migrate once and keep their decisions', async () => {
    const h = await harness({ legacy: true })
    await h.engine.lookNow()
    const migrated = h.engine.listAll().find((row) => row.title === 'Old dismissed finding')
    expect(migrated).toBeTruthy()
    expect(migrated?.status).toBe('dismissed')
    expect(migrated?.evidence[0].detail).toMatch(/carried over/i)
    expect(h.engine.listAll().some((row) => row.title === 'No Test Script Defined')).toBe(true)
  })

  it('an unreadable folder reports itself instead of reporting all clear', async () => {
    const dir = await freshDir()
    const engine = new ProactiveEngine({
      now: () => T0,
      dir: () => dir,
      workspaces: () => ['D:/gone/folder'],
      analyzer: async () => {
        throw new Error('cannot open')
      }
    })
    await engine.start()
    const result = await engine.lookNow()
    expect(result.outcome).toBe('failed')
    expect(result.error).toBe('cannot open')
    expect(result.watching[0].readable).toBe(false)
    expect(result.raised).toBe(0)
  })
})
