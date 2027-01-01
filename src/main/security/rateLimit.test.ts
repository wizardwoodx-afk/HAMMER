import { describe, expect, it } from 'vitest'
import { ManualClock } from './clock'
import {
  AdaptiveLimiter,
  GcraLimiter,
  KeyedRateLimiter,
  SlidingWindowLimiter,
  TokenBucket,
  rateLimitedError,
  subjectKey
} from './rateLimit'

describe('TokenBucket', () => {
  it('admits a full burst, then denies with an exact retry-after', () => {
    const bucket = new TokenBucket({ ratePerSec: 10, capacity: 5, clock: new ManualClock(0) })
    for (let i = 0; i < 5; i++) expect(bucket.tryTake().allowed).toBe(true)
    const denied = bucket.tryTake()
    expect(denied.allowed).toBe(false)
    expect(denied.retryAfterMs).toBe(100) // one token at 10/s
    expect(denied.remaining).toBe(0)
  })

  it('refills with time and supports fractional cost', () => {
    const clock = new ManualClock(0)
    const bucket = new TokenBucket({ ratePerSec: 10, capacity: 3, clock })
    bucket.tryTake(3)
    expect(bucket.tryTake(1).allowed).toBe(false)
    clock.advance(150) // 1.5 tokens
    expect(bucket.available()).toBeCloseTo(1.5)
    expect(bucket.tryTake(1.5).allowed).toBe(true)
    expect(bucket.tryTake(0.5).allowed).toBe(false)
  })

  it('awaitTake parks on the injected clock until affordable', async () => {
    const clock = new ManualClock(0)
    const bucket = new TokenBucket({ ratePerSec: 100, capacity: 1, clock })
    bucket.tryTake(1)
    const pending = bucket.awaitTake(1)
    clock.advance(10) // one token at 100/s
    await expect(pending).resolves.toBe(true)
  })

  it('awaitTake gives up at its deadline', async () => {
    const clock = new ManualClock(0)
    const bucket = new TokenBucket({ ratePerSec: 1, capacity: 1, clock })
    bucket.tryTake(1)
    const pending = bucket.awaitTake(1, 50)
    clock.advance(60)
    await expect(pending).resolves.toBe(false)
  })
})

describe('GcraLimiter', () => {
  it('admits exactly burstCells back-to-back, then shapes to the rate', () => {
    const clock = new ManualClock(0)
    const gcra = new GcraLimiter({ ratePerSec: 10, burstCells: 3, clock })
    expect(gcra.burstCells).toBe(3)
    expect(gcra.tryTake().allowed).toBe(true)
    expect(gcra.tryTake().allowed).toBe(true)
    expect(gcra.tryTake().allowed).toBe(true)
    const denied = gcra.tryTake()
    expect(denied.allowed).toBe(false)
    expect(denied.conformant).toBe(false)
    expect(denied.retryAfterMs).toBe(100)
    clock.advance(100)
    expect(gcra.tryTake().allowed).toBe(true)
  })

  it('a cost-N cell consumes N emission slots', () => {
    const gcra = new GcraLimiter({ ratePerSec: 10, burstCells: 5, clock: new ManualClock(0) })
    expect(gcra.tryTake(3).allowed).toBe(true)
    expect(gcra.tryTake(2).allowed).toBe(true)
    expect(gcra.tryTake(1).allowed).toBe(false)
  })

  it('peek never consumes', () => {
    const gcra = new GcraLimiter({ ratePerSec: 10, burstCells: 2, clock: new ManualClock(0) })
    expect(gcra.peek().allowed).toBe(true)
    expect(gcra.peek().allowed).toBe(true)
    expect(gcra.tryTake().allowed).toBe(true)
    expect(gcra.tryTake().allowed).toBe(true)
    expect(gcra.tryTake().allowed).toBe(false)
  })

  it('awaitTake waits out the shaping interval', async () => {
    const clock = new ManualClock(0)
    const gcra = new GcraLimiter({ ratePerSec: 10, burstCells: 1, clock })
    gcra.tryTake()
    const pending = gcra.awaitTake()
    clock.advance(100)
    await expect(pending).resolves.toBe(true)
  })
})

describe('SlidingWindowLimiter', () => {
  it('enforces the limit across slot boundaries (no fixed-window edge burst)', () => {
    const clock = new ManualClock(0)
    const sw = new SlidingWindowLimiter({ limit: 4, windowMs: 1000, slots: 4, clock })
    for (let i = 0; i < 4; i++) expect(sw.tryTake().allowed).toBe(true)
    clock.advance(249) // still inside the first slot
    expect(sw.tryTake().allowed).toBe(false)
    clock.advance(1) // new slot, same trailing window
    expect(sw.tryTake().allowed).toBe(false)
  })

  it('decays linearly and reports a precise retry-after', () => {
    const clock = new ManualClock(0)
    const sw = new SlidingWindowLimiter({ limit: 2, windowMs: 1000, slots: 4, clock })
    sw.tryTake(2)
    const denied = sw.tryTake(1)
    expect(denied.allowed).toBe(false)
    // Bucketed decay: never sooner than the window, never later than one slot more.
    expect(denied.retryAfterMs).toBeGreaterThanOrEqual(1000)
    expect(denied.retryAfterMs).toBeLessThanOrEqual(1250)
    clock.advance(denied.retryAfterMs)
    expect(sw.tryTake(1).allowed).toBe(true)
  })

  it('weighted cost is honored', () => {
    const sw = new SlidingWindowLimiter({ limit: 10, windowMs: 1000, clock: new ManualClock(0) })
    expect(sw.tryTake(7).allowed).toBe(true)
    expect(sw.tryTake(4).allowed).toBe(false)
    expect(sw.tryTake(3).allowed).toBe(true)
  })
})

describe('AdaptiveLimiter', () => {
  it('tightens under violations and relaxes after clean traffic', () => {
    const clock = new ManualClock(0)
    const adaptive = new AdaptiveLimiter({
      base: new TokenBucket({ ratePerSec: 10_000, capacity: 2, clock }),
      clock
    })
    expect(adaptive.currentFactor).toBe(1)
    adaptive.tryTake()
    adaptive.tryTake()
    adaptive.tryTake() // denied
    expect(adaptive.currentFactor).toBeLessThan(1)
    const tightened = adaptive.currentFactor
    for (let i = 0; i < 50; i++) {
      clock.advance(1) // plenty of refill at 10k/s
      adaptive.tryTake()
    }
    expect(adaptive.currentFactor).toBeGreaterThan(tightened)
    expect(adaptive.stats().violations).toBeGreaterThan(0)
  })

  it('setFactor clamps to the configured floor and 1', () => {
    const adaptive = new AdaptiveLimiter({
      base: new TokenBucket({ ratePerSec: 1, capacity: 1 }),
      minFactor: 0.2
    })
    adaptive.setFactor(0)
    expect(adaptive.currentFactor).toBe(0.2)
    adaptive.setFactor(9)
    expect(adaptive.currentFactor).toBe(1)
  })
})

describe('KeyedRateLimiter', () => {
  it('keeps per-subject budgets independent', () => {
    const clock = new ManualClock(0)
    const keyed = new KeyedRateLimiter({
      spec: { kind: 'gcra', ratePerSec: 1, burstCells: 2 },
      ttlMs: 60_000,
      clock
    })
    expect(keyed.take('ip:1.1.1.1').allowed).toBe(true)
    expect(keyed.take('ip:1.1.1.1').allowed).toBe(true)
    expect(keyed.take('ip:1.1.1.1').allowed).toBe(false)
    // A different subject is untouched by the first one's exhaustion.
    expect(keyed.take('user:u_1').allowed).toBe(true)
    expect(keyed.size()).toBe(2)
  })

  it('throws the typed RATE_LIMITED error with a retry hint', () => {
    const keyed = new KeyedRateLimiter({
      spec: { kind: 'token-bucket', ratePerSec: 1, capacity: 1 },
      ttlMs: 60_000,
      clock: new ManualClock(0)
    })
    keyed.takeOrThrow('run:r1')
    try {
      keyed.takeOrThrow('run:r1')
      expect.unreachable('second take should have thrown')
    } catch (e) {
      const error = e as { code?: string; details?: Record<string, unknown> }
      expect(error.code).toBe('RATE_LIMITED')
      expect(error.details?.['subject']).toBe('run:r1')
      expect(error.details?.['retryAfterMs']).toBeGreaterThan(0)
    }
  })

  it('sweeps idle subjects after the TTL', () => {
    const clock = new ManualClock(0)
    const keyed = new KeyedRateLimiter({
      spec: { kind: 'sliding-window', limit: 5, windowMs: 1000 },
      ttlMs: 500,
      clock
    })
    keyed.take('session:s1')
    keyed.take('session:s2')
    expect(keyed.size()).toBe(2)
    clock.advance(501)
    expect(keyed.sweep()).toBe(2)
    expect(keyed.size()).toBe(0)
  })

  it('rejects an invalid spec at construction, not on first use', () => {
    expect(
      () => new KeyedRateLimiter({ spec: { kind: 'gcra', ratePerSec: 0, burstCells: 1 }, ttlMs: 1000 })
    ).toThrow(/ratePerSec/)
  })

  it('peek does not consume', () => {
    const keyed = new KeyedRateLimiter({
      spec: { kind: 'token-bucket', ratePerSec: 1, capacity: 1 },
      ttlMs: 1000,
      clock: new ManualClock(0)
    })
    // Peeks never spend: two probes, then the real take still succeeds.
    expect(keyed.peek('ip:x').allowed).toBe(true)
    expect(keyed.peek('ip:x').allowed).toBe(true)
    expect(keyed.take('ip:x').allowed).toBe(true)
    expect(keyed.take('ip:x').allowed).toBe(false)
  })
})

describe('helpers', () => {
  it('subjectKey namespaces and refuses NUL', () => {
    expect(subjectKey('ip', '10.0.0.1')).toBe('ip:10.0.0.1')
    expect(subjectKey('agent-run', 'run_1')).toBe('agent-run:run_1')
    expect(() => subjectKey('user', 'u\u00001')).toThrow(/NUL/)
    expect(() => subjectKey('user', '')).toThrow(/non-empty/)
  })

  it('rateLimitedError carries the policy and retry hint', () => {
    const error = rateLimitedError('ip:1.2.3.4', {
      allowed: false,
      retryAfterMs: 250,
      remaining: 0,
      limit: 10,
      kind: 'gcra'
    })
    expect(error.code).toBe('RATE_LIMITED')
    expect(error.details).toMatchObject({ subject: 'ip:1.2.3.4', policy: 'gcra', retryAfterMs: 250, limit: 10 })
  })
})
