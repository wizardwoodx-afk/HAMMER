import { beforeEach, describe, expect, it } from 'vitest'
import { backpressure, shedError } from './backpressure'
import { circuitBreaker } from './circuit-breaker'
import { deadLetter } from './dead-letter'
import { classifyFailure, retryPolicyFor } from './failure-taxonomy'
import { idempotency } from './idempotency'
import { evaluate, resetStaleCircuits } from './runbooks'
import { saga } from './saga'
import type { SagaDefinition } from './saga'
import { backoffDelayMs, withDeadline, withRetry } from './retry'
import { bindInMemoryReliability } from './types'
import type { InMemoryRepositories } from './types'
import { domainError, ok, err } from './types'
import { runLiveness, setSchedulerProbe, watchdog } from './watchdog'

const HOUR = 60 * 60_000

describe('reliability', () => {
  let now = 1_700_000_000_000
  let repos: InMemoryRepositories

  beforeEach(() => {
    now = 1_700_000_000_000
    repos = bindInMemoryReliability({ clock: { now: () => now } })
    setSchedulerProbe(null)
  })

  describe('failure taxonomy', () => {
    it('classifies domain error codes before message text', () => {
      expect(classifyFailure(domainError('CIRCUIT_OPEN', 'anything'))).toBe('transient_network')
      expect(classifyFailure(domainError('RATE_LIMITED', 'anything'))).toBe('rate_limited')
      expect(classifyFailure(domainError('IDEMPOTENCY_CONFLICT', 'anything'))).toBe('permanent_validation')
      expect(classifyFailure(domainError('EGRESS_BLOCKED', 'anything'))).toBe('permanent_policy')
    })

    it('classifies raw messages and cause chains, and maps retry policies', () => {
      expect(classifyFailure('ECONNRESET while reading socket')).toBe('transient_network')
      expect(classifyFailure(new Error('Authentication failed (401)'))).toBe('auth_expired')
      const wrapped = new Error('request failed', { cause: new Error('fetch failed: ECONNREFUSED') })
      expect(classifyFailure(wrapped)).toBe('transient_network')
      expect(retryPolicyFor('rate_limited').baseDelayMs).toBe(2_000)
      expect(retryPolicyFor('permanent_policy').maxAttempts).toBe(0)
      expect(retryPolicyFor('unknown').maxAttempts).toBe(1)
    })
  })

  describe('retry and backoff', () => {
    it('bounds full-jitter backoff by the exponential cap and max', () => {
      expect(backoffDelayMs(1, 1_000, 10_000)).toBeGreaterThanOrEqual(0)
      expect(backoffDelayMs(1, 1_000, 10_000)).toBeLessThanOrEqual(1_000)
      expect(backoffDelayMs(8, 1_000, 5_000)).toBeLessThanOrEqual(5_000)
      expect(backoffDelayMs(1, 0, 0)).toBe(0)
    })

    it('retries transient failures up to the budget and returns the success', async () => {
      let calls = 0
      const seen: number[] = []
      const result = await withRetry(
        async () => {
          calls += 1
          return calls < 3 ? err(domainError('RATE_LIMITED', 'slow down', { retryable: true })) : ok('done')
        },
        { baseDelayMs: 0, maxDelayMs: 0, onAttempt: (n) => seen.push(n) },
      )
      expect(result).toEqual(ok('done'))
      expect(calls).toBe(3)
      expect(seen).toEqual([1, 2])
    })

    it('never retries a permanent failure, even with an explicit budget', async () => {
      let calls = 0
      const result = await withRetry(
        async () => {
          calls += 1
          return err(domainError('INVALID_INPUT', 'bad request'))
        },
        { maxAttempts: 5, baseDelayMs: 0, maxDelayMs: 0 },
      )
      expect(calls).toBe(1)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('INVALID_INPUT')
    })

    it('converts a missed deadline into a timeout error', async () => {
      const result = await withDeadline(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60))
        return ok('late')
      }, 5)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('MODEL_TIMEOUT')
    })
  })

  describe('idempotency', () => {
    it('replays a committed result instead of re-executing', async () => {
      let calls = 0
      const first = await idempotency.execute('k1', 'scope', 'hash-1', async () => {
        calls += 1
        return ok({ amount: 42 })
      })
      const second = await idempotency.execute('k1', 'scope', 'hash-1', async () => {
        calls += 1
        return ok({ amount: 99 })
      })
      expect(first).toEqual(ok({ amount: 42 }))
      expect(second).toEqual(ok({ amount: 42 }))
      expect(calls).toBe(1)
    })

    it('rejects a reused key with a different request hash', async () => {
      await idempotency.execute('k2', 'scope', 'hash-a', async () => ok('a'))
      const conflict = await idempotency.execute('k2', 'scope', 'hash-b', async () => ok('b'))
      expect(conflict.ok).toBe(false)
      if (!conflict.ok) expect(conflict.error.code).toBe('IDEMPOTENCY_CONFLICT')
    })

    it('reports a fresh in-flight lease and takes over an expired one via CAS', async () => {
      await repos.idempotency.create({
        key: 'k3',
        scope: 'scope',
        requestHash: 'hash-1',
        status: 'in_flight',
        resultJson: '{}',
        attempts: 1,
        lockedAt: now,
        expiresAt: now + HOUR,
      })
      const busy = await idempotency.execute('k3', 'scope', 'hash-1', async () => ok('never'))
      expect(busy.ok).toBe(false)
      if (!busy.ok) expect(busy.error.code).toBe('IDEMPOTENCY_IN_FLIGHT')

      const row = await repos.idempotency.findByKey('k3')
      if (row === null) throw new Error('missing row')
      await repos.idempotency.takeOver(row.id, 'in_flight', row.lockedAt, {
        lockedAt: now - 60_000,
        attempts: row.attempts + 1,
      })
      let calls = 0
      const taken = await idempotency.execute('k3', 'scope', 'hash-1', async () => {
        calls += 1
        return ok('took-over')
      })
      expect(taken).toEqual(ok('took-over'))
      expect(calls).toBe(1)
      const final = await repos.idempotency.findByKey('k3')
      expect(final?.status).toBe('succeeded')
      expect(final?.attempts).toBe(3)
    })

    it('purges expired records', async () => {
      await repos.idempotency.create({
        key: 'old',
        scope: 'scope',
        requestHash: 'h',
        status: 'succeeded',
        resultJson: JSON.stringify({ value: 1 }),
        attempts: 1,
        lockedAt: now - HOUR,
        expiresAt: now - 1,
      })
      const purged = await idempotency.purgeExpired()
      expect(purged).toEqual(ok(1))
      expect(await repos.idempotency.findByKey('old')).toBeNull()
    })
  })

  describe('circuit breaker', () => {
    it('opens after the failure threshold and rejects further calls', async () => {
      const failing = async () => err(domainError('MODEL_UNAVAILABLE', 'down'))
      for (let i = 0; i < 5; i += 1) await circuitBreaker.guard('llm', failing)
      const state = await circuitBreaker.state('llm')
      expect(state.ok && state.value.state).toBe('open')

      let calls = 0
      const rejected = await circuitBreaker.guard('llm', async () => {
        calls += 1
        return ok('should not run')
      })
      expect(calls).toBe(0)
      expect(rejected.ok).toBe(false)
      if (!rejected.ok) expect(rejected.error.code).toBe('CIRCUIT_OPEN')
    })

    it('transitions open -> half_open -> closed after cooldown and two probes', async () => {
      await circuitBreaker.trip('api', 'manual')
      const blocked = await circuitBreaker.guard('api', async () => ok('nope'))
      expect(blocked.ok).toBe(false)

      now += 30_001
      const probe1 = await circuitBreaker.guard('api', async () => ok('p1'))
      expect(probe1).toEqual(ok('p1'))
      expect((await circuitBreaker.state('api')).ok).toBe(true)

      const probe2 = await circuitBreaker.guard('api', async () => ok('p2'))
      expect(probe2).toEqual(ok('p2'))
      const closed = await circuitBreaker.state('api')
      expect(closed.ok && closed.value.state).toBe('closed')
    })

    it('re-opens when a half-open probe fails', async () => {
      await circuitBreaker.halfOpen('tools')
      const failed = await circuitBreaker.guard('tools', async () => err(domainError('MODEL_UNAVAILABLE', 'still down')))
      expect(failed.ok).toBe(false)
      const reopened = await circuitBreaker.state('tools')
      expect(reopened.ok && reopened.value.state).toBe('open')
    })

    it('refuses a second probe while one is in flight', async () => {
      await circuitBreaker.halfOpen('channel')
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const first = circuitBreaker.guard('channel', async () => {
        await gate
        return ok('first')
      })
      const second = await circuitBreaker.guard('channel', async () => ok('second'))
      expect(second.ok).toBe(false)
      if (!second.ok) expect(second.error.details?.retryAfterMs).toBeDefined()
      release()
      expect(await first).toEqual(ok('first'))
    })
  })

  describe('saga', () => {
    it('runs forward steps in order when all succeed', async () => {
      const order: string[] = []
      const def: SagaDefinition = {
        name: 'provision',
        steps: [
          { name: 'create', execute: async () => { order.push('create'); return ok(1) } },
          { name: 'configure', execute: async () => { order.push('configure'); return ok(2) } },
        ],
      }
      const result = await saga.run(def)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.value.status).toBe('succeeded')
      expect(order).toEqual(['create', 'configure'])
    })

    it('compensates completed steps in reverse order on failure', async () => {
      const undone: string[] = []
      const def: SagaDefinition = {
        name: 'three-step',
        steps: [
          {
            name: 'a',
            execute: async () => ok('a'),
            compensate: async () => { undone.push('a'); return ok(null) },
          },
          {
            name: 'b',
            execute: async () => ok('b'),
            compensate: async () => { undone.push('b'); return ok(null) },
          },
          { name: 'c', execute: async () => err(domainError('RATE_LIMITED', 'step c failed')) },
        ],
      }
      const result = await saga.run(def)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.code).toBe('RATE_LIMITED')
        expect(result.error.details?.compensated).toBe(true)
      }
      expect(undone).toEqual(['b', 'a'])
      const stored = await repos.sagas.listActionSteps((await repos.sagas.findRun('saga_1'))?.id ?? '')
      expect(stored.length).toBe(3)
    })

    it('reports SAGA_COMPENSATION_FAILED when a rollback step fails', async () => {
      const def: SagaDefinition = {
        name: 'bad-rollback',
        steps: [
          {
            name: 'a',
            execute: async () => ok('a'),
            compensate: async () => err(domainError('INTERNAL', 'cannot undo')),
          },
          { name: 'b', execute: async () => err(domainError('RATE_LIMITED', 'b failed')) },
        ],
      }
      const result = await saga.run(def)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('SAGA_COMPENSATION_FAILED')
      const run = await repos.sagas.findRun('saga_1')
      expect(run?.status).toBe('failed')
    })
  })

  describe('dead-letter queue', () => {
    it('enqueues, replays a resolved entry and ignores a second replay', async () => {
      const created = await deadLetter.enqueue({
        source: 'tool_call',
        subjectRef: 'tool-1',
        payload: { input: 'x' },
        errorText: 'ECONNRESET',
        maxAttempts: 3,
      })
      expect(created.ok).toBe(true)
      if (!created.ok) return

      let seen: Record<string, unknown> | null = null
      const replayed = await deadLetter.replay(created.value.id, async (payload) => {
        seen = payload
        return ok('fixed')
      })
      expect(replayed).toEqual(ok({ replayed: true, outcome: 'resolved' }))
      expect(seen).toEqual({ input: 'x' })

      const again = await deadLetter.replay(created.value.id, async () => ok('again'))
      expect(again).toEqual(ok({ replayed: false, outcome: 'already_resolved' }))
    })

    it('schedules a retry on failure and quarantines an exhausted entry', async () => {
      const created = await deadLetter.enqueue({
        source: 'run_step',
        subjectRef: 'step-1',
        payload: {},
        errorText: 'timeout',
        maxAttempts: 2,
      })
      if (!created.ok) throw new Error('enqueue failed')

      const first = await deadLetter.replay(created.value.id, async () => err(domainError('MODEL_TIMEOUT', 'again')))
      expect(first).toEqual(ok({ replayed: true, outcome: 'failed' }))
      const mid = await repos.deadLetters.findById(created.value.id)
      expect(mid?.attempts).toBe(1)
      expect(mid?.status).toBe('pending')
      expect(mid?.nextRetryAt).not.toBeNull()

      const second = await deadLetter.replay(created.value.id, async () => err(domainError('MODEL_TIMEOUT', 'again')))
      expect(second).toEqual(ok({ replayed: true, outcome: 'exhausted' }))
      const exhausted = await repos.deadLetters.findById(created.value.id)
      expect(exhausted?.errorText).toContain('DEAD_LETTER_EXHAUSTED')
      expect(exhausted?.status).toBe('pending')
    })

    it('processes only due, non-exhausted entries in a batch', async () => {
      const entry = await deadLetter.enqueue({
        source: 'trigger',
        subjectRef: 'trig-1',
        payload: {},
        errorText: 'rate limited',
      })
      if (!entry.ok) throw new Error('enqueue failed')
      await repos.deadLetters.update(entry.value.id, { nextRetryAt: now - 1 })

      const processed = await deadLetter.processDue(10, async () => ok('done'))
      expect(processed).toEqual(ok({ processed: 1, resolved: 1, deferred: 0 }))
      const stats = await deadLetter.stats()
      expect(stats.ok && stats.value.resolved).toBe(1)
    })

    it('discards an entry with an audit reason', async () => {
      const entry = await deadLetter.enqueue({
        source: 'recipe',
        subjectRef: 'recipe-1',
        payload: {},
        errorText: 'invalid input',
      })
      if (!entry.ok) throw new Error('enqueue failed')
      const discarded = await deadLetter.discard(entry.value.id, 'manual review')
      expect(discarded.ok && discarded.value.status).toBe('discarded')
      expect(discarded.ok && discarded.value.errorText).toContain('discarded: manual review')
    })
  })

  describe('watchdog', () => {
    it('notifies a stalled run and resolves the observation after a heartbeat', async () => {
      repos.seed.putRun({ id: 'run-1', status: 'act', updatedAt: now - 11 * 60_000 })
      const stalled = await watchdog.sweepRuns()
      expect(stalled).toEqual(ok({ stalled: 1, recovered: 0, aborted: 0 }))

      watchdog.heartbeat('run', 'run-1')
      const recovered = await watchdog.sweepRuns()
      expect(recovered).toEqual(ok({ stalled: 0, recovered: 1, aborted: 0 }))
    })

    it('aborts a run silent past the abort threshold', async () => {
      repos.seed.putRun({ id: 'run-2', status: 'plan', updatedAt: now - 31 * 60_000 })
      const result = await watchdog.sweepRuns()
      expect(result).toEqual(ok({ stalled: 0, recovered: 0, aborted: 1 }))
      expect((await repos.runs.find('run-2'))?.status).toBe('failed')
    })

    it('detects a repeated tool signature as a deadlock suspect', async () => {
      for (let i = 0; i < 12; i += 1) {
        repos.seed.addToolStep({ runId: 'run-3', toolName: 'fs.read', argsJson: '{"path":"a"}', createdAt: now })
      }
      const result = await watchdog.sweepDeadlockSuspects()
      expect(result).toEqual(ok(undefined))
      const recent = await watchdog.listRecent(10, 'warning')
      expect(recent.ok && recent.value.some((v) => v.kind === 'deadlock_suspect')).toBe(true)
    })

    it('reports scheduler liveness through the injected probe', async () => {
      expect(runLiveness().healthy).toBe(false)
      setSchedulerProbe(() => now - 3 * 30_000 - 1)
      expect(runLiveness().healthy).toBe(false)
      expect(await watchdog.sweepSchedulerHeartbeat()).toEqual(ok(undefined))
      const missed = await watchdog.listRecent(10)
      expect(missed.ok && missed.value.some((v) => v.kind === 'heartbeat_missed')).toBe(true)

      setSchedulerProbe(() => now)
      expect(runLiveness().healthy).toBe(true)
    })
  })

  describe('runbooks and backpressure', () => {
    it('resets stale open circuits and evaluates all checks', async () => {
      await circuitBreaker.trip('stale-dep', 'test')
      now += 11 * 60_000
      const reset = await resetStaleCircuits()
      expect(reset.ok && reset.value.count).toBe(1)
      const state = await circuitBreaker.state('stale-dep')
      expect(state.ok && state.value.state).toBe('half_open')

      const result = await evaluate()
      expect(result.ok).toBe(true)
    })

    it('rejects work at the depth gate and converts shedding to an error', () => {
      expect(backpressure.configure('api', { maxDepth: 2, refillPerSec: 100 })).toEqual(ok(undefined))
      const decision = backpressure.admit('api', 2)
      expect(decision.admitted).toBe(false)
      expect(decision.reason).toBe('queue_full')
      expect(backpressure.admit('nope' as 'api', 0).reason).toBe('unknown_queue')
      expect(shedError('api').code).toBe('RATE_LIMITED')
      expect(backpressure.configure('api', { maxDepth: 0 }).ok).toBe(false)
    })
  })
})
