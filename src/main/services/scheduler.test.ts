import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CreateTaskInput, ScheduleRecord, TaskEvent, TaskStatus } from '@shared/types'
import { AgentTaskQueue, type QueueItem, type QueueLimits } from '../agent/queue'
import { Scheduler, type SchedulerStore } from './scheduler'
import { scheduleQueueAgentId } from './schedulerQueue'

const START = Date.parse('2026-02-01T00:00:00.000Z')

interface Clock {
  now: number
}

interface FakeTask {
  id: string
  status: TaskStatus
}

interface Harness {
  dir: string
  clock: Clock
  queue: AgentTaskQueue
  store: SchedulerStore & {
    records: ScheduleRecord[]
    tasks: Map<string, FakeTask>
    createTask: ReturnType<typeof vi.fn>
    updateSchedule: ReturnType<typeof vi.fn>
  }
  scheduler: Scheduler
  sendMessage: ReturnType<typeof vi.fn>
  toast: ReturnType<typeof vi.fn>
  emit(event: TaskEvent): void
  cleanup(): Promise<void>
}

const opened: Harness[] = []

afterEach(async () => {
  await Promise.all(opened.splice(0).map((harness) => harness.cleanup()))
})

function scheduleRecord(overrides: Partial<ScheduleRecord> = {}): ScheduleRecord {
  return {
    id: 'schedule_test-1',
    title: 'Nightly report',
    prompt: 'Write the report',
    cron: '0 0 * * *',
    enabled: true,
    permissionMode: 'auto',
    folders: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function eventBus(): {
  subscribe: (listener: (event: TaskEvent) => void) => () => void
  emit: (event: TaskEvent) => void
} {
  const listeners = new Set<(event: TaskEvent) => void>()
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit(event) {
      for (const listener of [...listeners]) listener(event)
    }
  }
}

function makeStore(records: ScheduleRecord[]): Harness['store'] {
  const tasks = new Map<string, FakeTask>()
  let counter = 0
  const createTask = vi.fn(async (_input: CreateTaskInput) => {
    const task: FakeTask = { id: `task_${(counter += 1)}`, status: 'running' }
    tasks.set(task.id, task)
    return task
  })
  const updateSchedule = vi.fn(async (id: string, patch: Partial<ScheduleRecord>) => {
    const record = records.find((candidate) => candidate.id === id)
    if (!record) throw new Error('Schedule not found')
    Object.assign(record, patch)
    return record
  })
  return {
    records,
    tasks,
    listSchedules: () => [...records],
    getSchedule: (id) => records.find((candidate) => candidate.id === id),
    createSchedule: async (input) => {
      const record: ScheduleRecord = {
        id: `schedule_test-${(counter += 1)}`,
        title: input.title,
        prompt: input.prompt,
        cron: input.cron,
        enabled: input.enabled !== false,
        permissionMode: input.permissionMode,
        folders: input.folders ?? [],
        ...(input.oneShot ? { oneShot: true } : {}),
        createdAt: new Date().toISOString()
      }
      records.push(record)
      return record
    },
    createTask,
    updateSchedule,
    getTask: (id) => tasks.get(id)
  } as Harness['store']
}

async function makeHarness(
  options: {
    records?: ScheduleRecord[]
    timeoutMs?: number
    queue?: AgentTaskQueue
    dir?: string
    clock?: Clock
    queueLimits?: Partial<QueueLimits>
  } = {}
): Promise<Harness> {
  const dir = options.dir ?? (await mkdtemp(join(tmpdir(), 'selfimpulse-scheduler-')))
  const clock = options.clock ?? { now: START }
  const queue =
    options.queue ??
    new AgentTaskQueue({
      rootDir: dir,
      clock: () => clock.now,
      limits: {
        leaseMs: 60_000,
        maxAttempts: 1,
        backoffBaseMs: 1_000,
        backoffMaxMs: 1_000,
        maxDepth: 10,
        maxConcurrentLeases: 1,
        ...options.queueLimits
      }
    })
  const records = options.records ?? [scheduleRecord()]
  const store = makeStore(records)
  const events = eventBus()
  const sendMessage = vi.fn(async () => undefined)
  const toast = vi.fn()
  const scheduler = new Scheduler({
    store,
    runtime: { sendMessage },
    queue,
    subscribe: events.subscribe,
    toast,
    now: () => new Date(clock.now).toISOString(),
    log: () => undefined,
    completionTimeoutMs: options.timeoutMs ?? 1_000
  })
  const harness: Harness = {
    dir,
    clock,
    queue,
    store,
    scheduler,
    sendMessage,
    toast,
    emit: events.emit,
    async cleanup() {
      scheduler.shutdown()
      await rm(dir, { recursive: true, force: true })
    }
  }
  opened.push(harness)
  return harness
}

async function waitFor<T>(
  read: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 3_000
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (predicate(value)) return value
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function firstItem(queue: AgentTaskQueue, scheduleId: string): Promise<QueueItem> {
  const snapshot = await queue.snapshot(scheduleQueueAgentId(scheduleId))
  const item = snapshot.items[0]
  if (!item) throw new Error('queue is empty')
  return item
}

describe('scheduler durable run queue', () => {
  it('refuses an overlapping tick, then allows the next run after ack', async () => {
    const h = await makeHarness()

    await h.scheduler.runNow('schedule_test-1')
    expect(h.sendMessage).toHaveBeenCalledTimes(1)
    expect(h.toast.mock.calls.some(([level]) => level === 'success')).toBe(false)

    await h.scheduler.runNow('schedule_test-1')
    expect(h.sendMessage).toHaveBeenCalledTimes(1)
    expect(h.toast).toHaveBeenCalledWith('info', expect.stringContaining('still running'))

    h.emit({ type: 'status', taskId: 'task_1', status: 'done' })
    await waitFor(
      () => h.queue.snapshot(scheduleQueueAgentId('schedule_test-1')),
      (snapshot) => snapshot.items[0]?.status === 'succeeded'
    )
    expect(h.toast).toHaveBeenCalledWith(
      'success',
      expect.stringContaining('finished'),
      'task_1'
    )

    await h.scheduler.runNow('schedule_test-1')
    expect(h.sendMessage).toHaveBeenCalledTimes(2)
  })

  it('keeps different schedules independent while one is running', async () => {
    const h = await makeHarness({
      records: [
        scheduleRecord(),
        scheduleRecord({ id: 'schedule_test-2', title: 'Second job' })
      ]
    })

    await h.scheduler.runNow('schedule_test-1')
    await h.scheduler.runNow('schedule_test-2')

    expect(h.sendMessage).toHaveBeenCalledTimes(2)
    expect(
      (await h.queue.snapshot(scheduleQueueAgentId('schedule_test-1'))).running
    ).toBe(1)
    expect(
      (await h.queue.snapshot(scheduleQueueAgentId('schedule_test-2'))).running
    ).toBe(1)
  })

  it('records the run on the schedule but keeps lastTaskId', async () => {
    const h = await makeHarness()
    await h.scheduler.runNow('schedule_test-1')

    expect(h.store.updateSchedule).toHaveBeenCalledWith('schedule_test-1', {
      lastRunAt: new Date(START).toISOString(),
      lastTaskId: 'task_1'
    })
    expect(h.store.records[0].lastTaskId).toBe('task_1')
    expect(h.store.records[0].lastRunAt).toBe(new Date(START).toISOString())
  })

  it('nacks a failed run with the error', async () => {
    const h = await makeHarness()
    await h.scheduler.runNow('schedule_test-1')

    h.emit({ type: 'status', taskId: 'task_1', status: 'error', error: 'model exploded' })
    const item = await waitFor(
      () => firstItem(h.queue, 'schedule_test-1'),
      (candidate) => candidate.status === 'failed'
    )

    expect(item.lastError).toBe('model exploded')
    expect(item.lease).toBeNull()
    expect(h.toast).toHaveBeenCalledWith(
      'error',
      expect.stringContaining('model exploded'),
      'task_1'
    )
  })

  it('nacks a run that never reports a terminal state', async () => {
    const h = await makeHarness({ timeoutMs: 25 })
    await h.scheduler.runNow('schedule_test-1')

    const item = await waitFor(
      () => firstItem(h.queue, 'schedule_test-1'),
      (candidate) => candidate.status === 'failed'
    )

    expect(item.lastError).toContain('timed out')
    expect(item.lease).toBeNull()
  })

  it('acks exactly once even when terminal events repeat', async () => {
    const h = await makeHarness()
    const ack = vi.spyOn(h.queue, 'ack')
    await h.scheduler.runNow('schedule_test-1')

    h.emit({ type: 'status', taskId: 'task_1', status: 'done' })
    h.emit({ type: 'status', taskId: 'task_1', status: 'done' })
    h.emit({ type: 'status', taskId: 'task_1', status: 'error', error: 'late' })
    const item = await waitFor(
      () => firstItem(h.queue, 'schedule_test-1'),
      (candidate) => candidate.status === 'succeeded'
    )

    expect(ack).toHaveBeenCalledTimes(1)
    const token = ack.mock.calls[0][2]
    await expect(
      h.queue.ack(scheduleQueueAgentId('schedule_test-1'), item.id, token)
    ).rejects.toMatchObject({ code: 'queue/not-claimable' })
  })

  it('recovers an expired lease after a restart', async () => {
    const clock: Clock = { now: START }
    const dir = await mkdtemp(join(tmpdir(), 'selfimpulse-scheduler-recovery-'))
    const limits: Partial<QueueLimits> = { leaseMs: 60_000, maxAttempts: 3 }
    const before = new AgentTaskQueue({ rootDir: dir, clock: () => clock.now, limits })
    const record = scheduleRecord()
    const agentId = scheduleQueueAgentId(record.id)
    await before.enqueue(agentId, {
      task: { kind: 'schedule-run', input: { scheduleId: record.id } }
    })
    expect(await before.claim(agentId, 'crashed-run')).not.toBeNull()

    clock.now += 61_000
    // A fresh queue over the same directory is the post-restart process.
    const after = new AgentTaskQueue({ rootDir: dir, clock: () => clock.now, limits })
    const h = await makeHarness({
      records: [record],
      queue: after,
      dir,
      clock
    })

    await h.scheduler.init()
    const snapshot = await after.snapshot(agentId)
    expect(snapshot.items[0].status).toBe('queued')
    expect(snapshot.items[0].lastError).toContain('lease expired')
    expect(snapshot.running).toBe(0)
  })

  it('creates a chat-intent schedule once and dedupes the repeat', async () => {
    const h = await makeHarness({ records: [] })
    await h.scheduler.init()

    const first = await h.scheduler.createFromText('remind me in 10 minutes to call Sam')
    expect(first?.existing).toBe(false)
    expect(first?.record.oneShot).toBe(true)
    expect(first?.record.prompt).toMatch(/call Sam/i)
    expect(first?.record.enabled).toBe(true)

    const again = await h.scheduler.createFromText('remind me in 10 minutes to call Sam')
    expect(again?.existing).toBe(true)
    expect(again?.record.id).toBe(first?.record.id)
    expect(h.store.records).toHaveLength(1)

    expect(await h.scheduler.createFromText('hello, nice day today')).toBeNull()
  })

  it('derives a path-safe, collision-resistant queue agent id', () => {
    const colon = scheduleQueueAgentId('schedule:a')
    const dash = scheduleQueueAgentId('schedule-a')
    expect(colon).not.toBe(dash)
    expect(colon).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
    expect(scheduleQueueAgentId('x'.repeat(300)).length).toBeLessThanOrEqual(120)
  })
})
