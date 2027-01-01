import { describe, expect, it } from 'vitest'
import {
  createDailyBriefObserver,
  createScratchObserver,
  createStaleWaitingObserver,
  dueScratchTasks,
  parseIntervalMs,
  parseScratchTasks,
  type ObserverContext
} from './observers'
import { defaultState } from './persist'
import type { EngineState, TriggerEvent } from './types'

const NOW = Date.parse('2026-12-11T12:00:00.000Z')

function ctx(overrides: Partial<ObserverContext> = {}): ObserverContext {
  return {
    now: () => NOW,
    workspaces: () => [],
    lastLookAt: null,
    cadenceMs: 30 * 60_000,
    label: (path) => path || 'workspace',
    ...overrides
  }
}

function trigger(kind: TriggerEvent['kind']): TriggerEvent {
  return { id: 't1', kind, occurredAt: NOW, key: 'k', cooldownMs: 0, payload: {} }
}

describe('stale-waiting observer', () => {
  it('raises one urgent candidate per overdue item and skips fresh ones', async () => {
    const observer = createStaleWaitingObserver({
      listStale: async () => [
        { id: 'task_1', title: 'Fix the build', kind: 'task', waitingSinceMs: NOW - 3 * 3_600_000 },
        { id: 'appr_1', title: 'Deploy?', kind: 'approval', waitingSinceMs: NOW - 5 * 3_600_000 },
        { id: 'task_2', title: 'Fresh wait', kind: 'task', waitingSinceMs: NOW - 1_000 }
      ]
    })
    const result = await observer.onTrigger(trigger('heartbeat'), ctx())
    expect(result.candidates).toHaveLength(2)
    expect(result.candidates[0]).toMatchObject({ origin: 'stale-waiting', severity: 'warning', taskId: 'task_1' })
    expect(result.candidates[1]?.taskId).toBeUndefined()
    expect(result.candidates[1]?.evidence[0]?.ref).toBe('appr_1')
  })

  it('ignores task events (not a reason to re-read the waiting list)', async () => {
    let called = false
    const observer = createStaleWaitingObserver({
      listStale: async () => {
        called = true
        return []
      }
    })
    const result = await observer.onTrigger(trigger('task_event'), ctx())
    expect(result.candidates).toEqual([])
    expect(called).toBe(false)
  })
})

describe('scratch parsing', () => {
  it('parses intervals', () => {
    expect(parseIntervalMs('30m')).toBe(30 * 60_000)
    expect(parseIntervalMs('2h')).toBe(2 * 3_600_000)
    expect(parseIntervalMs('1d')).toBe(86_400_000)
    expect(parseIntervalMs('soon')).toBeNull()
  })

  it('parses a tasks block with name/interval/prompt', () => {
    const tasks = parseScratchTasks(
      [
        '# Standing checks',
        '',
        'tasks:',
        '- name: inbox-triage',
        '  interval: 30m',
        '  prompt: "Check urgent unread mail."',
        '- name: weekly-sweep',
        '  interval: 7d',
        '  prompt: Sweep the repo.',
        '',
        'Free prose after the block.'
      ].join('\n')
    )
    expect(tasks).toEqual([
      { name: 'inbox-triage', intervalMs: 30 * 60_000, prompt: 'Check urgent unread mail.' },
      { name: 'weekly-sweep', intervalMs: 7 * 86_400_000, prompt: 'Sweep the repo.' }
    ])
  })

  it('falls back to plain checklist lines', () => {
    const tasks = parseScratchTasks('# Checks\n\n- [ ] Anything urgent?\n- [x] Done thing\n')
    expect(tasks.map((t) => t.prompt)).toEqual(['Anything urgent?', 'Done thing'])
    expect(tasks[0]?.intervalMs).toBeNull()
  })

  it('dueScratchTasks respects intervals and never-run', () => {
    const tasks = parseScratchTasks(
      'tasks:\n- name: a\n  interval: 30m\n  prompt: "A"\n- name: b\n  interval: 2h\n  prompt: "B"\n'
    )
    const last = new Map([
      ['a', NOW - 10 * 60_000],
      ['b', NOW - 3 * 3_600_000]
    ])
    expect(dueScratchTasks(tasks, last, NOW).map((t) => t.name)).toEqual(['b'])
    expect(dueScratchTasks(tasks, new Map(), NOW).map((t) => t.name)).toEqual(['a', 'b'])
  })
})

describe('scratch observer', () => {
  it('raises due checks and records their runs', async () => {
    const runs: Array<[string, number]> = []
    const observer = createScratchObserver({
      readScratch: async () =>
        'tasks:\n- name: triage\n  interval: 30m\n  prompt: "Check the inbox."\n',
      getLastRun: () => null,
      recordRun: async (name, at) => {
        runs.push([name, at])
      }
    })
    const result = await observer.onTrigger(trigger('heartbeat'), ctx())
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]).toMatchObject({ origin: 'scratch', suggestedAction: 'Check the inbox.' })
    expect(runs).toEqual([['triage', NOW]])
  })
})

describe('daily brief observer', () => {
  it('raises one candidate carrying its local day when due', async () => {
    const state: EngineState = { ...defaultState(NOW), dailyBrief: true }
    const observer = createDailyBriefObserver({
      dueBrief: async () => ({ lines: ['3 tasks finished.'], localDay: '2026-12-11' })
    })
    const result = await observer.onTrigger(trigger('heartbeat'), ctx({ engineState: state }))
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]).toMatchObject({ origin: 'daily-brief', briefDay: '2026-12-11', severity: 'info' })
  })

  it('stays quiet when the brief is not due', async () => {
    const observer = createDailyBriefObserver({ dueBrief: async () => null })
    const result = await observer.onTrigger(
      trigger('heartbeat'),
      ctx({ engineState: { ...defaultState(NOW), dailyBrief: true } })
    )
    expect(result.candidates).toEqual([])
  })
})
