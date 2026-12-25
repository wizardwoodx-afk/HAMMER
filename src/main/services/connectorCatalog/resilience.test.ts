import { describe, expect, it, vi } from 'vitest'
import {
  backoffDelayMs,
  CircuitBreaker,
  isRetryableHttpStatus,
  parseRetryAfterMs,
  ProviderResilience,
  ProviderResilienceRegistry,
  RATE_LIMIT_TIERS,
  rateLimitForProvider,
  TokenBucket
} from './resilience'
import { ConnectorAuthError, ConnectorCircuitOpenError, ConnectorRateLimitError } from './errors'

/** Deterministic clock + sleep for limiter tests (no real timers). */
function fakeTime(): { now: () => number; sleep: (ms: number) => Promise<void>; clock: { value: number }; sleeps: number[] } {
  const clock = { value: 0 }
  const sleeps: number[] = []
  return {
    clock,
    sleeps,
    now: () => clock.value,
    sleep: async (ms) => {
      sleeps.push(ms)
      clock.value += ms
    }
  }
}

describe('token bucket', () => {
  it('serves the burst immediately, then paces at the sustained rate', async () => {
    const time = fakeTime()
    const bucket = new TokenBucket({ requestsPerSecond: 1, burstSeconds: 2 }, { now: time.now, sleep: time.sleep })
    expect(bucket.tryTake()).toBe(true)
    expect(bucket.tryTake()).toBe(true)
    expect(bucket.tryTake()).toBe(false)
    await bucket.take()
    expect(time.sleeps).toEqual([1000])
  })

  it('refills over elapsed time', async () => {
    const time = fakeTime()
    const bucket = new TokenBucket({ requestsPerSecond: 2, burstSeconds: 1 }, { now: time.now, sleep: time.sleep })
    expect(bucket.tryTake()).toBe(true)
    expect(bucket.tryTake()).toBe(true)
    expect(bucket.tryTake()).toBe(false)
    time.clock.value += 500
    expect(bucket.tryTake()).toBe(true)
  })

  it('rejects a non-positive rate', () => {
    expect(() => new TokenBucket({ requestsPerSecond: 0, burstSeconds: 1 })).toThrow(/positive/)
    expect(() => new TokenBucket({ requestsPerSecond: 1, burstSeconds: 0 })).toThrow(/positive/)
  })

  it('resolves provider tiers with a standard fallback', () => {
    expect(rateLimitForProvider('slack')).toBe(RATE_LIMIT_TIERS.standard)
    expect(rateLimitForProvider('github')).toBe(RATE_LIMIT_TIERS.conservative)
    expect(rateLimitForProvider('unknown-provider')).toBe(RATE_LIMIT_TIERS.standard)
  })
})

describe('circuit breaker', () => {
  it('opens after the failure threshold and refuses locally', async () => {
    const time = fakeTime()
    const breaker = new CircuitBreaker({ failureThreshold: 2, openMs: 1000, now: time.now })
    const failing = async (): Promise<void> => {
      throw new Error('boom')
    }
    await expect(breaker.execute(failing)).rejects.toThrow('boom')
    await expect(breaker.execute(failing)).rejects.toThrow('boom')
    expect(breaker.currentState).toBe('open')
    await expect(breaker.execute(async () => 1)).rejects.toBeInstanceOf(ConnectorCircuitOpenError)
  })

  it('half-opens after the cooldown, closes on a successful probe', async () => {
    const time = fakeTime()
    const breaker = new CircuitBreaker({ failureThreshold: 1, openMs: 1000, now: time.now })
    await expect(breaker.execute(async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(breaker.currentState).toBe('open')
    time.clock.value += 1000
    await expect(breaker.execute(async () => 'ok')).resolves.toBe('ok')
    expect(breaker.currentState).toBe('closed')
  })

  it('re-opens when a half-open probe fails', async () => {
    const time = fakeTime()
    const breaker = new CircuitBreaker({ failureThreshold: 1, openMs: 500, now: time.now })
    await expect(breaker.execute(async () => { throw new Error('boom') })).rejects.toThrow('boom')
    time.clock.value += 500
    await expect(breaker.execute(async () => { throw new Error('still down') })).rejects.toThrow('still down')
    expect(breaker.currentState).toBe('open')
  })

  it('limits concurrent half-open probes', async () => {
    const time = fakeTime()
    const breaker = new CircuitBreaker({ failureThreshold: 1, openMs: 100, halfOpenMax: 1, now: time.now })
    await expect(breaker.execute(async () => { throw new Error('boom') })).rejects.toThrow('boom')
    time.clock.value += 100
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const probe = breaker.execute(async () => { await gate; return 'probe' })
    await expect(breaker.execute(async () => 'second')).rejects.toBeInstanceOf(ConnectorCircuitOpenError)
    release()
    await expect(probe).resolves.toBe('probe')
  })

  it('does not count non-retryable connector failures as provider outages', async () => {
    const breaker = new CircuitBreaker({ failureThreshold: 1 })
    await expect(breaker.execute(async () => { throw new ConnectorAuthError('dead token') })).rejects.toBeInstanceOf(ConnectorAuthError)
    expect(breaker.currentState).toBe('closed')
  })

  it('counts retryable connector failures', async () => {
    const breaker = new CircuitBreaker({ failureThreshold: 1 })
    await expect(breaker.execute(async () => { throw new ConnectorRateLimitError('slow down') })).rejects.toBeInstanceOf(ConnectorRateLimitError)
    expect(breaker.currentState).toBe('open')
  })
})

describe('retry helpers', () => {
  it('classifies retryable HTTP statuses', () => {
    for (const status of [408, 425, 429, 500, 502, 503, 504]) expect(isRetryableHttpStatus(status)).toBe(true)
    for (const status of [400, 401, 403, 404, 422]) expect(isRetryableHttpStatus(status)).toBe(false)
  })

  it('parses Retry-After seconds, HTTP dates and junk', () => {
    expect(parseRetryAfterMs('3')).toBe(3000)
    expect(parseRetryAfterMs('0')).toBe(0)
    expect(parseRetryAfterMs('-5')).toBe(0)
    expect(parseRetryAfterMs('9999')).toBe(120_000)
    const now = Date.parse('2026-01-01T00:00:00Z')
    expect(parseRetryAfterMs('Thu, 01 Jan 2026 00:00:05 GMT', now)).toBe(5000)
    expect(parseRetryAfterMs('not a date')).toBeNull()
    expect(parseRetryAfterMs(undefined)).toBeNull()
    expect(parseRetryAfterMs('')).toBeNull()
  })

  it('produces jittered exponential backoff within the ceiling', () => {
    const never = () => 0
    const always = () => 1
    expect(backoffDelayMs(0, { random: never })).toBe(0)
    expect(backoffDelayMs(0, { random: always })).toBe(500)
    expect(backoffDelayMs(2, { random: always })).toBe(2000)
    expect(backoffDelayMs(10, { random: always })).toBe(15_000)
  })
})

describe('provider resilience', () => {
  it('retries retryable failures and then succeeds', async () => {
    const time = fakeTime()
    let attempts = 0
    const resilience = new ProviderResilience({
      provider: 'slack',
      rateLimit: { requestsPerSecond: 1000, burstSeconds: 1 },
      maxRetries: 2,
      now: time.now,
      sleep: time.sleep,
      random: () => 1
    })
    const result = await resilience.run(async () => {
      attempts += 1
      if (attempts < 3) throw new ConnectorRateLimitError('slow down')
      return 'ok'
    })
    expect(result).toBe('ok')
    expect(attempts).toBe(3)
    expect(time.sleeps).toEqual([500, 1000])
  })

  it('honors a provider Retry-After hint over the backoff', async () => {
    const time = fakeTime()
    let attempts = 0
    const resilience = new ProviderResilience({
      provider: 'github',
      rateLimit: { requestsPerSecond: 1000, burstSeconds: 1 },
      maxRetries: 1,
      now: time.now,
      sleep: time.sleep,
      random: () => 1
    })
    await resilience.run(async () => {
      attempts += 1
      if (attempts === 1) throw new ConnectorRateLimitError('slow down', { retryAfterMs: 4321 })
      return 'ok'
    })
    expect(time.sleeps).toEqual([4321])
  })

  it('does not retry non-retryable failures', async () => {
    const time = fakeTime()
    const operation = vi.fn(async () => {
      throw new ConnectorAuthError('dead token')
    })
    const resilience = new ProviderResilience({
      provider: 'slack',
      rateLimit: { requestsPerSecond: 1000, burstSeconds: 1 },
      maxRetries: 3,
      now: time.now,
      sleep: time.sleep
    })
    await expect(resilience.run(operation)).rejects.toBeInstanceOf(ConnectorAuthError)
    expect(operation).toHaveBeenCalledTimes(1)
  })

  it('gives one shared envelope per provider', () => {
    const registry = new ProviderResilienceRegistry()
    const first = registry.forProvider('slack')
    const second = registry.forProvider('slack')
    expect(second).toBe(first)
    expect(registry.forProvider('github')).not.toBe(first)
    expect(registry.get('slack')).toBe(first)
    registry.clear()
    expect(registry.get('slack')).toBeUndefined()
  })
})
