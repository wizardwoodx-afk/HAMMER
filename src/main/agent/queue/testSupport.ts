/**
 * Shared harness for the queue suites: a temporary profile directory, a
 * controllable clock and deterministic ids, so backoff and expiry assertions
 * are exact instead of timing-dependent.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentTaskQueue } from './agentQueue'
import type { QueueItem, QueueLimits } from './schemas'
import { AgentQueueStore } from './store'

export interface QueueClock {
  now: number
}

export interface QueueHarness {
  dir: string
  store: AgentQueueStore
  queue: AgentTaskQueue
  clock: QueueClock
  /** Move the shared clock; every queue instance in the harness follows it. */
  advance(ms: number): void
  /** The clock as the ISO string the queue records. */
  at(): string
  /** A fresh queue instance over the same directory, as after a restart. */
  reopen(limits?: Partial<QueueLimits>): AgentTaskQueue
  enqueue(
    agentId: string,
    kind: string,
    extra?: { maxAttempts?: number; id?: string }
  ): Promise<QueueItem>
  cleanup(): Promise<void>
}

const START = Date.parse('2026-02-01T00:00:00.000Z')

export async function makeQueueHarness(limits: Partial<QueueLimits> = {}): Promise<QueueHarness> {
  const dir = await mkdtemp(join(tmpdir(), 'selfimpulse-queue-'))
  const clock: QueueClock = { now: START }
  let counter = 0
  const idFactory = (prefix: string): string => `${prefix}_${(counter += 1)}`
  const baseLimits: Partial<QueueLimits> = {
    leaseMs: 60_000,
    maxAttempts: 3,
    backoffBaseMs: 1_000,
    backoffMaxMs: 8_000,
    maxDepth: 50,
    maxConcurrentLeases: 1,
    ...limits
  }
  const queue = new AgentTaskQueue({
    rootDir: dir,
    clock: () => clock.now,
    idFactory,
    limits: baseLimits
  })
  return {
    dir,
    store: new AgentQueueStore({ rootDir: dir }),
    queue,
    clock,
    advance(ms) {
      clock.now += ms
    },
    at() {
      return new Date(clock.now).toISOString()
    },
    reopen(overrides) {
      return new AgentTaskQueue({
        rootDir: dir,
        clock: () => clock.now,
        idFactory,
        limits: { ...baseLimits, ...overrides }
      })
    },
    enqueue(agentId, kind, extra = {}) {
      return queue.enqueue(agentId, { task: { kind, input: {} }, ...extra })
    },
    async cleanup() {
      await rm(dir, { recursive: true, force: true })
    }
  }
}
