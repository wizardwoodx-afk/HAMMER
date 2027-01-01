import { describe, expect, it } from 'vitest'
import { ManualClock } from './clock'
import {
  difficultyForTarget,
  expectedHashes,
  leadingZeroBits,
  PowService,
  powDigest,
  Tarpit
} from './challenge'

describe('proof-of-work primitives', () => {
  it('counts leading zero bits big-endian', () => {
    expect(leadingZeroBits(new Uint8Array([0xff]))).toBe(0)
    expect(leadingZeroBits(new Uint8Array([0x01]))).toBe(7)
    expect(leadingZeroBits(new Uint8Array([0x0f]))).toBe(4)
    expect(leadingZeroBits(new Uint8Array([0x00, 0x0f]))).toBe(12)
    expect(leadingZeroBits(new Uint8Array([0x00, 0x00]))).toBe(16)
  })

  it('domain-separates the digest by challenge and salt', () => {
    const a = powDigest('c1', 's1', '1')
    const b = powDigest('c2', 's1', '1')
    const c = powDigest('c1', 's2', '1')
    const d = powDigest('c1', 's1', '2')
    const hexes = [a, b, c, d].map((digest) => Buffer.from(digest).toString('hex'))
    expect(new Set(hexes).size).toBe(4)
  })

  it('scales expected work exponentially', () => {
    expect(expectedHashes(1)).toBe(2)
    expect(expectedHashes(10)).toBe(1024)
    expect(difficultyForTarget(1024)).toBe(10)
    expect(difficultyForTarget(1)).toBe(1)
    expect(() => expectedHashes(0)).toThrow(/positive/)
    expect(() => difficultyForTarget(0)).toThrow(/>= 1/)
  })
})

describe('PowService', () => {
  it('issues, solves and accepts exactly once', () => {
    const clock = new ManualClock(1000)
    const pow = new PowService(clock)
    const challenge = pow.issue({ subject: 'ip:1.2.3.4', difficultyBits: 8 })
    expect(challenge.issuedAt).toBe(1000)
    expect(challenge.expiresAt).toBe(1000 + 5 * 60_000)
    const solution = pow.solve(challenge)
    expect(pow.verify(challenge.challengeId, solution.nonce)).toMatchObject({ valid: true, difficultyBits: 8 })
    // The nonce is burned: a replay is rejected.
    expect(pow.verify(challenge.challengeId, solution.nonce).reason).toBe('replayed-nonce')
  })

  it('rejects wrong nonces, unknown challenges and expired ones', () => {
    const clock = new ManualClock(0)
    const pow = new PowService(clock)
    const challenge = pow.issue({ subject: 's', difficultyBits: 12, ttlMs: 100 })
    expect(pow.verify(challenge.challengeId, '0').reason).toBe('insufficient-difficulty')
    expect(pow.verify('missing', '0').reason).toBe('unknown-challenge')
    clock.advance(101)
    expect(pow.verify(challenge.challengeId, '0').reason).toBe('expired')
  })

  it('bounds attempts per challenge', () => {
    const pow = new PowService(new ManualClock(0))
    const challenge = pow.issue({ subject: 's', difficultyBits: 8, maxAttempts: 2 })
    pow.verify(challenge.challengeId, 'nope')
    pow.verify(challenge.challengeId, 'nope')
    expect(pow.verify(challenge.challengeId, 'nope').reason).toBe('attempts-exhausted')
  })

  it('maps failures to typed errors in requireValid', () => {
    const clock = new ManualClock(0)
    const pow = new PowService(clock)
    const challenge = pow.issue({ subject: 's', difficultyBits: 8, ttlMs: 10 })
    try {
      pow.requireValid(challenge.challengeId, 'wrong')
      expect.unreachable('should have thrown')
    } catch (e) {
      expect((e as { code?: string }).code).toBe('POLICY_DENIED')
    }
    clock.advance(11)
    try {
      pow.requireValid(challenge.challengeId, 'wrong')
      expect.unreachable('should have thrown')
    } catch (e) {
      expect((e as { code?: string }).code).toBe('CAPABILITY_EXPIRED')
    }
  })

  it('sweeps expired challenges', () => {
    const clock = new ManualClock(0)
    const pow = new PowService(clock)
    pow.issue({ subject: 'a', ttlMs: 10 })
    pow.issue({ subject: 'b', ttlMs: 10_000 })
    clock.advance(11)
    expect(pow.trackedChallenges()).toBe(2)
    expect(pow.sweep()).toBe(1)
    expect(pow.trackedChallenges()).toBe(1)
  })

  it('validates issue options', () => {
    const pow = new PowService()
    expect(() => pow.issue({ subject: '' })).toThrow(/subject/)
    expect(() => pow.issue({ subject: 's', difficultyBits: 0 })).toThrow(/difficultyBits/)
    expect(() => pow.issue({ subject: 's', difficultyBits: 33 })).toThrow(/difficultyBits/)
    expect(() => pow.issue({ subject: 's', ttlMs: -1 })).toThrow(/ttlMs/)
    expect(() => pow.issue({ subject: 's', maxAttempts: 0 })).toThrow(/maxAttempts/)
  })
})

describe('Tarpit', () => {
  it('escalates delays per strike and keeps stages monotone', () => {
    const clock = new ManualClock(0)
    const tarpit = new Tarpit({ baseMs: 100, factor: 2, maxMs: 1000, jitterRatio: 0.2, rand: () => 0, clock })
    const first = tarpit.strike('ip:1')
    expect(first).toMatchObject({ stage: 0, delayMs: 100 })
    const second = tarpit.strike('ip:1')
    expect(second).toMatchObject({ stage: 1, delayMs: 200 })
    const third = tarpit.strike('ip:1')
    expect(third).toMatchObject({ stage: 2, delayMs: 400 })
    expect(tarpit.stageOf('ip:1')).toBe(2)
    expect(tarpit.tracked()).toBe(1)
  })

  it('caps the delay at maxMs', () => {
    const tarpit = new Tarpit({ baseMs: 100, factor: 2, maxMs: 250, rand: () => 0 })
    tarpit.strike('s')
    tarpit.strike('s')
    expect(tarpit.strike('s').delayMs).toBe(250)
  })

  it('adds jitter inside the configured band', () => {
    const tarpit = new Tarpit({ baseMs: 100, factor: 2, jitterRatio: 0.5, rand: () => 1, quietResetMs: 0 })
    // quietResetMs 0 means every strike resets the stage; delay = 100 + 50.
    expect(tarpit.strike('s').delayMs).toBe(150)
  })

  it('resets a subject after the quiet period and on demand', () => {
    const clock = new ManualClock(0)
    const tarpit = new Tarpit({ baseMs: 100, factor: 2, quietResetMs: 1000, rand: () => 0, clock })
    tarpit.strike('s')
    tarpit.strike('s')
    expect(tarpit.stageOf('s')).toBe(1)
    tarpit.reset('s')
    expect(tarpit.stageOf('s')).toBe(0)
    tarpit.strike('s')
    clock.advance(1001)
    expect(tarpit.strike('s').stage).toBe(0)
  })

  it('punish actually waits on the injected clock', async () => {
    const clock = new ManualClock(0)
    const tarpit = new Tarpit({ baseMs: 100, rand: () => 0, clock })
    let settled = false
    const pending = tarpit.punish('s').then(() => {
      settled = true
    })
    expect(clock.pendingSleeps()).toBe(1)
    expect(settled).toBe(false)
    clock.advance(100)
    await pending
    expect(settled).toBe(true)
  })

  it('validates its options', () => {
    expect(() => new Tarpit({ baseMs: 0 })).toThrow(/baseMs/)
    expect(() => new Tarpit({ jitterRatio: 1 })).toThrow(/jitterRatio/)
    expect(() => new Tarpit({ factor: 1.1, jitterRatio: 0.2 })).toThrow(/monotone/)
    expect(() => new Tarpit().delayForStage(-1)).toThrow(/stage/)
  })
})
