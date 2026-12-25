/**
 * Anti-replay tests: sliding u64 window verdicts and the bounded handshake
 * nonce cache.
 */

import { describe, expect, it } from 'vitest'
import { isSelfImpulseError } from '@shared/sovereign'
import { NONCE_CACHE_MAX_CAPACITY, NonceCache, REPLAY_WINDOW_MAX_SIZE, ReplayWindow } from './replay'

function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown = null
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught, 'expected the call to throw').not.toBeNull()
  expect(isSelfImpulseError(caught)).toBe(true)
  expect((caught as { code: string }).code).toBe(code)
}

describe('ReplayWindow', () => {
  it('accepts the first sequence whatever its value', () => {
    const window = new ReplayWindow()
    expect(window.inspect(1_000_000)).toBe('fresh')
    expect(window.accept(1_000_000)).toBe(true)
    expect(window.highest()).toBe(1_000_000n)
    expect(window.acceptedCount()).toBe(1)
  })

  it('rejects duplicates, stale and over-the-horizon sequences', () => {
    const window = new ReplayWindow(4)
    window.accept(10)
    expect(window.inspect(10)).toBe('duplicate')
    expect(window.accept(10)).toBe(false)
    expect(window.lastVerdict()).toBe('duplicate')
    window.accept(14) // forward jump of exactly the window width
    expect(window.inspect(9)).toBe('stale')
    expect(window.accept(9)).toBe(false)
    expect(window.lastVerdict()).toBe('stale')
    expect(window.inspect(19)).toBe('ahead')
    expect(window.accept(19)).toBe(false)
    expect(window.lastVerdict()).toBe('ahead')
  })

  it('accepts late arrivals inside the window without moving the frontier', () => {
    const window = new ReplayWindow(8)
    window.accept(5)
    window.accept(9)
    expect(window.inspect(6)).toBe('fresh')
    expect(window.accept(6)).toBe(true)
    expect(window.highest()).toBe(9n)
    expect(window.has(6)).toBe(true)
    expect(window.has(7)).toBe(false)
  })

  it('inspect never mutates the window', () => {
    const window = new ReplayWindow(4)
    expect(window.inspect(3)).toBe('fresh')
    expect(window.inspect(3)).toBe('fresh')
    expect(window.highest()).toBeNull()
    expect(window.acceptedCount()).toBe(0)
  })

  it('treats number and bigint inputs identically and supports full u64', () => {
    const window = new ReplayWindow(4)
    expect(window.accept(100n)).toBe(true)
    expect(window.inspect(100)).toBe('duplicate')
    expect(window.inspect(101)).toBe('fresh')
    const wide = new ReplayWindow(1024)
    const big = 2n ** 63n
    expect(wide.accept(big)).toBe(true)
    expect(wide.inspect(big + 1n)).toBe('fresh')
    expect(wide.inspect(2n ** 64n - 1n)).toBe('ahead')
  })

  it('validates size and sequence inputs', () => {
    expectCode(() => new ReplayWindow(0), 'INVALID_INPUT')
    expectCode(() => new ReplayWindow(REPLAY_WINDOW_MAX_SIZE + 1), 'INVALID_INPUT')
    const window = new ReplayWindow()
    expectCode(() => window.inspect(-1), 'INVALID_INPUT')
    expectCode(() => window.inspect(1.5), 'INVALID_INPUT')
    expectCode(() => window.inspect(-1n), 'INVALID_INPUT')
    expectCode(() => window.inspect(2n ** 64n), 'INVALID_INPUT')
  })
})

describe('NonceCache', () => {
  it('records entries and flags a replay', () => {
    const cache = new NonceCache(4)
    const nonce = Uint8Array.of(1, 2, 3)
    expect(cache.record(nonce)).toBe(true)
    expect(cache.has(nonce)).toBe(true)
    expect(cache.record(nonce)).toBe(false)
    expect(cache.size()).toBe(1)
  })

  it('evicts the oldest entry at capacity', () => {
    const cache = new NonceCache(2)
    cache.record(Uint8Array.of(1))
    cache.record(Uint8Array.of(2))
    cache.record(Uint8Array.of(3))
    expect(cache.has(Uint8Array.of(1))).toBe(false)
    expect(cache.has(Uint8Array.of(2))).toBe(true)
    expect(cache.has(Uint8Array.of(3))).toBe(true)
  })

  it('refreshes a replayed nonce so a flood cannot evict it', () => {
    const cache = new NonceCache(2)
    cache.record(Uint8Array.of(1))
    cache.record(Uint8Array.of(2))
    expect(cache.record(Uint8Array.of(1))).toBe(false) // replay refreshes 1
    cache.record(Uint8Array.of(3)) // evicts 2, not 1
    expect(cache.has(Uint8Array.of(1))).toBe(true)
    expect(cache.has(Uint8Array.of(2))).toBe(false)
  })

  it('validates capacity and nonces', () => {
    expectCode(() => new NonceCache(0), 'INVALID_INPUT')
    expectCode(() => new NonceCache(NONCE_CACHE_MAX_CAPACITY + 1), 'INVALID_INPUT')
    expectCode(() => new NonceCache().record(new Uint8Array(0)), 'INVALID_INPUT')
  })
})
