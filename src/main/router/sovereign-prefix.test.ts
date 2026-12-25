/**
 * SelfImpulse — the sovereign router's prefix cache tests: tokenization,
 * multi-level quantized matching, per-model separation, LRU, TTL,
 * savings accounting and deterministic hashing.
 */

import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import {
  DEFAULT_PREFIX_MAX_ENTRIES,
  DEFAULT_PREFIX_TTL_MS,
  PREFIX_CACHE_HIT_COST_FRACTION,
  PREFIX_LEVELS,
  PrefixCache,
  hashPrefix,
  levelLabel,
  levelTokenCount,
  prefixCacheKey,
  tokenizePrompt
} from './index'
import { isSelfImpulseError } from '@shared/sovereign'
import type { SelfImpulseError } from '@shared/sovereign'

/** Assert a sync call throws a SelfImpulseError with the given code. */
function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown = null
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, 'expected the call to throw').not.toBeNull()
  expect(isSelfImpulseError(caught)).toBe(true)
  expect((caught as SelfImpulseError).code).toBe(code)
}

/** A mutable deterministic clock. */
function testClock(start = 1_700_000_000_000): { now: () => number; advance: (ms: number) => void } {
  let current = start
  return { now: () => current, advance: (ms: number) => (current += ms) }
}

/** A prompt with exactly `n` words. */
function words(n: number, prefix = 'word'): string {
  return Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ')
}

// ---------------------------------------------------------------------------
// Tokenization + hashing
// ---------------------------------------------------------------------------

describe('tokenizePrompt', () => {
  it('normalizes to lowercase ASCII alphanumeric runs', () => {
    expect(tokenizePrompt('Hello, World! 42x')).toEqual(['hello', 'world', '42x'])
    expect(tokenizePrompt('deploy-to-prod.yaml')).toEqual(['deploy', 'to', 'prod', 'yaml'])
    expect(tokenizePrompt('')).toEqual([])
    expect(tokenizePrompt('?!.-;')).toEqual([])
  })

  it('drops non-ASCII letters as separators (the character class is ASCII)', () => {
    expect(tokenizePrompt('Größe über')).toEqual(['gr', 'e', 'ber'])
    expect(tokenizePrompt('café latte')).toEqual(['caf', 'latte'])
  })

  it('is deterministic (same text, same tokens)', () => {
    expect(tokenizePrompt('the same TEXT!')).toEqual(tokenizePrompt('the same TEXT!'))
  })

  it('rejects non-strings', () => {
    expectCode(() => tokenizePrompt(42 as unknown as string), 'INVALID_INPUT')
  })
})

describe('hashPrefix + levelTokenCount + prefixCacheKey', () => {
  it('is SHA-256 of the space-joined token prefix — hand-computed', () => {
    const tokens = ['alpha', 'beta', 'gamma']
    const expected = createHash('sha256').update('alpha beta', 'utf8').digest('hex')
    expect(hashPrefix(tokens, 2)).toBe(expected)
    // Deterministic: same tokens → same hash; different text → different.
    expect(hashPrefix(tokens, 2)).toBe(hashPrefix(['alpha', 'beta'], 2))
    expect(hashPrefix(tokens, 3)).not.toBe(hashPrefix(tokens, 2))
    expect(hashPrefix(['a', 'b', 'a', 'b'], 4)).toBe(
      createHash('sha256').update('a b a b', 'utf8').digest('hex')
    )
  })

  it('the same TEXT always hashes to the same value (determinism)', () => {
    const text = 'one two three four five six seven eight'
    const tokens = tokenizePrompt(text)
    expect(hashPrefix(tokens, 8)).toBe(hashPrefix(tokenizePrompt(text), 8))
  })

  it('validates count bounds', () => {
    expectCode(() => hashPrefix(['a'], -1), 'INVALID_INPUT')
    expectCode(() => hashPrefix(['a'], 2), 'INVALID_INPUT')
    expectCode(() => hashPrefix(['a'], 1.5), 'INVALID_INPUT')
    expect(hashPrefix([], 0)).toBe(createHash('sha256').update('', 'utf8').digest('hex'))
  })

  it('levelTokenCount floors total × level', () => {
    expect(levelTokenCount(8, 1)).toBe(8)
    expect(levelTokenCount(8, 0.75)).toBe(6)
    expect(levelTokenCount(8, 0.5)).toBe(4)
    expect(levelTokenCount(8, 0.25)).toBe(2)
    expect(levelTokenCount(7, 0.25)).toBe(1)
    expect(levelTokenCount(3, 0.25)).toBe(0)
    expectCode(() => levelTokenCount(-1, 0.5), 'INVALID_INPUT')
    expectCode(() => levelTokenCount(8, 0), 'INVALID_INPUT')
    expectCode(() => levelTokenCount(8, 1.5), 'INVALID_INPUT')
  })

  it('prefixCacheKey is model-scoped, level-scoped, hash-addressed', () => {
    expect(prefixCacheKey('phi-4-mini', 1, 'a'.repeat(64))).toBe(`phi-4-mini|1|${'a'.repeat(64)}`)
    expect(prefixCacheKey('m', 0.75, 'b'.repeat(64))).toBe(`m|0.75|${'b'.repeat(64)}`)
    expectCode(() => prefixCacheKey('', 1, 'a'.repeat(64)), 'INVALID_INPUT')
    expectCode(() => prefixCacheKey('m', 0.5, 'short'), 'INVALID_INPUT')
    expectCode(() => prefixCacheKey('m', 2, 'a'.repeat(64)), 'INVALID_INPUT')
  })

  it('exports the documented constants and labels', () => {
    expect(PREFIX_LEVELS).toEqual([1, 0.75, 0.5, 0.25])
    expect(PREFIX_CACHE_HIT_COST_FRACTION).toBe(0.1)
    expect(DEFAULT_PREFIX_MAX_ENTRIES).toBe(256)
    expect(DEFAULT_PREFIX_TTL_MS).toBe(30 * 60 * 1000)
    expect(levelLabel(1)).toBe('full')
    expect(levelLabel(0.75)).toBe('75')
    expect(levelLabel(0.5)).toBe('50')
    expect(levelLabel(0.25)).toBe('25')
    expectCode(() => levelLabel(0.3), 'INVALID_INPUT')
  })
})

// ---------------------------------------------------------------------------
// Multi-level matching
// ---------------------------------------------------------------------------

describe('PrefixCache — multi-level quantized matching', () => {
  it('a full-level hit: identical prompt, tokensSaved = the recorded count', () => {
    const cache = new PrefixCache()
    const prompt = words(8) // 8 tokens
    cache.record('model-a', tokenizePrompt(prompt), 8_000)

    const hit = cache.lookup('model-a', prompt)
    expect(hit).not.toBeNull()
    expect(hit?.level).toBe(1)
    expect(hit?.tokensSaved).toBe(8)
    // microsSaved = floor(tokenCount × perToken × 0.9) with perToken = 8000/8 = 1000.
    expect(hit?.microsSaved).toBe(Math.floor(8 * 1_000 * 0.9))
    expect(hit?.key).toBe(prefixCacheKey('model-a', 1, hashPrefix(tokenizePrompt(prompt), 8)))
  })

  it('same-bucket growth hits the 75% level: 8-token record, 9-token lookup', () => {
    const cache = new PrefixCache()
    // floor(8 × 0.75) = floor(9 × 0.75) = 6 → the 75% keys coincide when
    // the first 6 tokens are shared. (floor(8 × .5) = floor(9 × .5) = 4 too —
    // the longest level wins the lookup.)
    const base = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']
    cache.record('m', base, 8_000)
    const grown = [...base, 'b9']
    const hit = cache.lookup('m', grown.join(' '))
    expect(hit).not.toBeNull()
    expect(hit?.level).toBe(0.75)
    expect(hit?.tokensSaved).toBe(6)
  })

  it('same-bucket growth hits the 50% level: 10-token record, 11-token lookup', () => {
    const cache = new PrefixCache()
    // floor(10 × 0.75) = 7 ≠ floor(11 × 0.75) = 8 (no 75% collision), but
    // floor(10 × 0.5) = floor(11 × 0.5) = 5 → the 50% keys coincide.
    const base = Array.from({ length: 10 }, (_, i) => `a${i}`)
    cache.record('m', base, 10_000)
    const grown = [...base, 'b10']
    const hit = cache.lookup('m', grown.join(' '))
    expect(hit).not.toBeNull()
    expect(hit?.level).toBe(0.5)
    expect(hit?.tokensSaved).toBe(5)
  })

  it('same-bucket growth hits the 25% level: 8-token record, 11-token lookup', () => {
    const cache = new PrefixCache()
    // full 11≠8; 75% 8≠6; 50% 5≠4; 25% floor(2.75)=2 = floor(2)=2 ✓.
    const base = Array.from({ length: 8 }, (_, i) => `a${i}`)
    cache.record('m', base, 8_000)
    const grown = [...base, 'b8', 'b9', 'b10']
    const hit = cache.lookup('m', grown.join(' '))
    expect(hit).not.toBeNull()
    expect(hit?.level).toBe(0.25)
    expect(hit?.tokensSaved).toBe(2)
  })

  it('prompts that grow across a level bucket boundary hit only the surviving level', () => {
    const cache = new PrefixCache()
    const base = Array.from({ length: 12 }, (_, i) => `a${i}`)
    cache.record('m', base, 1_200)
    // A plain one-token append stays in the 75% bucket (floor(12×.75) =
    // floor(13×.75) = 9), so growth is caught; deeper growth (15 tokens)
    // falls out of the 75% and 50% buckets but still lands in the 25% one
    // (floor(12×.25) = floor(15×.25) = 3).
    const appended = [...base, 'b12']
    expect(cache.lookup('m', appended.join(' '))?.level).toBe(0.75)
    const deepGrowth = Array.from({ length: 15 }, (_, i) => (i < 12 ? `a${i}` : `b${i}`))
    const hit = cache.lookup('m', deepGrowth.join(' '))
    expect(hit?.level).toBe(0.25)
    expect(hit?.tokensSaved).toBe(3)
    // A completely different prefix misses at every level.
    expect(cache.lookup('m', words(20, 'other'))).toBeNull()
    // A shorter prompt than the record never hits (quantization is
    // one-directional: it catches growth, not shrinkage).
    expect(cache.lookup('m', base.slice(0, 11).join(' '))).toBeNull()
  })

  it('per-model key separation: the same prompt does not transfer across models', () => {
    const cache = new PrefixCache()
    cache.record('model-a', tokenizePrompt(words(8)), 8_000)
    expect(cache.lookup('model-b', words(8))).toBeNull()
    cache.record('model-b', tokenizePrompt(words(8)), 4_000)
    const hitB = cache.lookup('model-b', words(8))
    expect(hitB?.microsSaved).toBe(Math.floor(8 * 500 * 0.9))
    // Both models' entries coexist.
    expect(cache.size()).toBe(8) // 2 levels? no — 8 tokens → 4 levels × 2 models
  })

  it('recording is idempotent per key: re-record refreshes, never duplicates', () => {
    const cache = new PrefixCache()
    const tokens = tokenizePrompt(words(8))
    cache.record('m', tokens, 8_000)
    const sizeAfterFirst = cache.size()
    cache.record('m', tokens, 16_000)
    expect(cache.size()).toBe(sizeAfterFirst)
    // The refreshed blended rate is the new one.
    const hit = cache.lookup('m', words(8))
    expect(hit?.microsSaved).toBe(Math.floor(8 * 2_000 * 0.9))
  })

  it('short prompts key only the levels that cover ≥ 1 token', () => {
    const cache = new PrefixCache()
    cache.record('m', tokenizePrompt('one'), 100) // 1 token → only the full level
    expect(cache.size()).toBe(1)
    cache.record('m', tokenizePrompt('one two'), 100) // 2 tokens → full(2) + 75%(1) + 50%(1)
    expect(cache.size()).toBe(1 + 3)
    cache.record('m', [], 100) // zero tokens → nothing keyed
    expect(cache.size()).toBe(4)
    expect(cache.lookup('m', 'one two')?.tokensSaved).toBe(2)
  })
})

// ---------------------------------------------------------------------------
// LRU + TTL
// ---------------------------------------------------------------------------

describe('PrefixCache — LRU eviction at capacity', () => {
  it('evicts the least recently touched entry beyond maxEntries', () => {
    // One-token prompts key exactly one entry each.
    const cache = new PrefixCache({ maxEntries: 4 })
    const keys: string[] = []
    for (let i = 0; i < 5; i++) {
      const tokens = [`t${i}`]
      cache.record('m', tokens, 100)
      keys.push(prefixCacheKey('m', 1, hashPrefix(tokens, 1)))
    }
    expect(cache.size()).toBe(4)
    // The first entry was evicted; the last four survive.
    expect(cache.entry(keys[0] ?? '')).toBeNull()
    for (const key of keys.slice(1)) {
      expect(cache.entry(key)).not.toBeNull()
    }
  })

  it('a lookup refreshes recency and protects the touched entry', () => {
    const cache = new PrefixCache({ maxEntries: 2 })
    const first = ['a']
    const second = ['b']
    const third = ['c']
    cache.record('m', first, 100)
    cache.record('m', second, 100)
    // Touch the first — it becomes most-recent.
    expect(cache.lookup('m', 'a')).not.toBeNull()
    cache.record('m', third, 100) // evicts the least-recent: second
    expect(cache.size()).toBe(2)
    expect(cache.lookup('m', 'a')?.tokensSaved).toBe(1)
    expect(cache.lookup('m', 'b')).toBeNull()
    expect(cache.lookup('m', 'c')?.tokensSaved).toBe(1)
  })

  it('entry() is a read-only audit view (no LRU refresh, no hit counting)', () => {
    const cache = new PrefixCache({ maxEntries: 2 })
    cache.record('m', ['a'], 100)
    const key = prefixCacheKey('m', 1, hashPrefix(['a'], 1))
    expect(cache.entry(key)?.perTokenMicros).toBe(100)
    expect(cache.stats().hits).toBe(0)
    // The copy is defensive — mutating it cannot corrupt the cache.
    const view = cache.entry(key)
    if (view !== null) {
      view.tokenCount = 999
      expect(cache.entry(key)?.tokenCount).toBe(1)
    }
    // And the entry is still LRU-oldest (no refresh happened).
    cache.record('m', ['b'], 100)
    cache.record('m', ['c'], 100)
    expect(cache.entry(key)).toBeNull()
  })
})

describe('PrefixCache — TTL expiry', () => {
  it('entries expire after the TTL and then miss', () => {
    const clock = testClock()
    const cache = new PrefixCache({ ttlMs: 1_000, clock: clock.now })
    cache.record('m', tokenizePrompt(words(4)), 400)
    expect(cache.lookup('m', words(4))).not.toBeNull()
    clock.advance(999)
    expect(cache.lookup('m', words(4))).not.toBeNull() // not yet expired
    clock.advance(1)
    expect(cache.lookup('m', words(4))).toBeNull()
    expect(cache.stats().misses).toBe(1)
  })

  it('sweep() reports and removes expired entries lazily', () => {
    const clock = testClock()
    const cache = new PrefixCache({ ttlMs: 60_000, clock: clock.now })
    cache.record('m', tokenizePrompt(words(8)), 8_000)
    expect(cache.sweep()).toBe(0)
    clock.advance(60_000)
    expect(cache.sweep()).toBe(4)
    expect(cache.size()).toBe(0)
    expect(cache.sweep()).toBe(0)
  })

  it('re-recording refreshes the TTL anchor', () => {
    const clock = testClock()
    const cache = new PrefixCache({ ttlMs: 60_000, clock: clock.now })
    cache.record('m', tokenizePrompt(words(4)), 400)
    clock.advance(50_000)
    cache.record('m', tokenizePrompt(words(4)), 400) // new anchor
    clock.advance(50_000) // 100s after the FIRST record, 50s after the second
    expect(cache.lookup('m', words(4))).not.toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Accounting
// ---------------------------------------------------------------------------

describe('PrefixCache — stats and accounting after mixed traffic', () => {
  it('counts hits, misses, tokensSaved, microsSaved and the hit rate', () => {
    const cache = new PrefixCache()
    // Traffic: 3 hits, 2 misses with known token counts and rates.
    cache.record('m', tokenizePrompt(words(10)), 10_000) // perToken = 1000
    expect(cache.lookup('m', words(10))).not.toBeNull() // hit 1: 10 tokens, 9000 micros
    expect(cache.lookup('m', words(10))).not.toBeNull() // hit 2: 10 tokens, 9000 micros
    expect(cache.lookup('m', 'zzz unknown prompt')).toBeNull() // miss 1
    cache.record('m', tokenizePrompt(words(4, 'alt')), 400) // perToken = 100
    expect(cache.lookup('m', words(4, 'alt'))).not.toBeNull() // hit 3: 4 tokens, 360 micros
    expect(cache.lookup('m', words(6, 'zzz'))).toBeNull() // miss 2

    const stats = cache.stats()
    expect(stats.hits).toBe(3)
    expect(stats.misses).toBe(2)
    expect(stats.hitRate).toBeCloseTo(3 / 5, 10)
    expect(stats.tokensSaved).toBe(10 + 10 + 4)
    expect(stats.microsSaved).toBe(9_000 + 9_000 + 360)
    // Entries: 4 levels for the 10-token prompt + 4 for the 4-token one.
    expect(stats.entries).toBe(8)
  })

  it('clear() resets entries and counters', () => {
    const cache = new PrefixCache()
    cache.record('m', tokenizePrompt(words(8)), 8_000)
    expect(cache.lookup('m', words(8))).not.toBeNull()
    cache.clear()
    expect(cache.stats()).toEqual({
      entries: 0,
      hits: 0,
      misses: 0,
      tokensSaved: 0,
      microsSaved: 0,
      hitRate: 0
    })
    expect(cache.lookup('m', words(8))).toBeNull()
  })

  it('hitRate is exactly 0 before any lookup', () => {
    expect(new PrefixCache().stats().hitRate).toBe(0)
  })

  it('validates constructor options and method inputs', () => {
    expectCode(() => new PrefixCache({ maxEntries: 0 }), 'INVALID_INPUT')
    expectCode(() => new PrefixCache({ ttlMs: 0 }), 'INVALID_INPUT')
    expectCode(() => new PrefixCache({ clock: 'nope' as unknown as () => number }), 'INVALID_INPUT')
    const cache = new PrefixCache()
    expectCode(() => cache.lookup('', 'x'), 'INVALID_INPUT')
    expectCode(() => cache.lookup('m', 5 as unknown as string), 'INVALID_INPUT')
    expectCode(() => cache.record('m' .repeat(129), ['a'], 1), 'INVALID_INPUT')
    expectCode(() => cache.record('m', [''], 1), 'INVALID_INPUT')
    expectCode(() => cache.record('m', ['a'], -1), 'INVALID_INPUT')
    expectCode(() => cache.record('m', ['a'], 1.5), 'INVALID_INPUT')
    expectCode(() => cache.record('m', 'a' as unknown as string[], 1), 'INVALID_INPUT')
  })
})
