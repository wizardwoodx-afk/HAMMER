/**
 * SelfImpulse — the sovereign router's prefix cache.
 *
 * The router consults this cache on every lane decision: a prompt whose
 * leading tokens were already paid for on the same model is served from
 * cache at a fraction of the price. This module owns the whole mechanism:
 *
 * ## Tokenization
 *
 * `tokenizePrompt` normalizes a prompt into lowercase alphanumeric runs.
 * It is deliberately model-agnostic — the cache needs a stable, shared
 * notion of "prompt words" so two prompts that share a leading segment
 * hash to the same prefix key regardless of which provider's tokenizer
 * would eventually count them. Identical prompts always tokenize
 * identically; the join with single spaces is injective on token sequences
 * (alphanumeric runs cannot contain spaces), which is what makes a hash
 * equality imply an exact shared prefix (see "Quantized matching" below).
 *
 * ## Quantized matching (the multi-level design)
 *
 * Hashing the full prompt only ever matches identical-length prompts. To
 * catch *extended* prompts (a conversation turn appended to a cached
 * conversation), the cache keys four quantized prefixes of every recorded
 * prompt: 100%, 75%, 50% and 25% of its tokens. A level-L key of a lookup
 * prompt equals a recorded level-L key only when BOTH prompts yield the
 * same `floor(tokens × L)` count AND their leading token sequences are
 * identical — a different token count produces a different-length string
 * and therefore a different SHA-256. The consequence is honest and worth
 * stating plainly: a hit at level L covers exactly `entry.tokenCount`
 * tokens (the recorded prompt's quantized prefix length), and prompts grow
 * across a level's bucket boundary without hitting it. This quantization is
 * the documented price of a hash-addressable prefix cache; the levels
 * (four, at fixed fractions) bound the worst case to a 25% floor of
 * coverage detection.
 *
 * ## Pricing the savings
 *
 * `record(model, promptTokens, outputCostMicros)` seeds the cache from a
 * LIVE inference receipt and derives a blended per-token rate
 * (`outputCostMicros / max(1, tokens)`) for that entry. When a later
 * lookup hits the entry, the saved micros are
 * `floor(tokenCount × perToken × (1 − PREFIX_CACHE_HIT_COST_FRACTION))` —
 * cached tokens are assumed to bill at 10% of list (the same assumption the
 * hybrid facade uses to adjust its pre-flight estimate, so the decision
 * estimate and the audited savings never disagree).
 *
 * ## Eviction
 *
 * Bounded LRU (`maxEntries`, default 256) with a 30-minute TTL from
 * recording time. Lookups and records sweep expired entries first (lazy
 * TTL — no timers, no background churn), and capacity is enforced by
 * evicting the least-recently-touched entry (Map insertion order after a
 * delete+set refresh).
 *
 * The cache is intentionally in-memory: a 30-minute TTL keyed to prompt
 * freshness would rarely survive a restart, and the entries carry no
 * information the receipts do not already persist. The module therefore
 * holds no file handles and contributes nothing to boot recovery.
 */

import { createHash } from 'node:crypto'
import { SelfImpulseError, type PrefixCacheStats } from '@shared/sovereign'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * The fraction of list price a cached (prefix-matched) token bills at.
 * 0.1 = 10%: the shared industry assumption behind provider prompt-cache
 * pricing (Anthropic and OpenAI both discount cached input tokens far
 * below list; 10% is the conservative planning figure this router uses for
 * both the pre-flight estimate and the audited savings).
 */
export const PREFIX_CACHE_HIT_COST_FRACTION = 0.1

/** Default maximum number of entries the cache retains. */
export const DEFAULT_PREFIX_MAX_ENTRIES = 256

/** Default time-to-live of a recorded entry, in milliseconds (30 minutes). */
export const DEFAULT_PREFIX_TTL_MS = 30 * 60 * 1000

/** The multi-level quantization fractions, longest first. */
export const PREFIX_LEVELS: readonly number[] = [1, 0.75, 0.5, 0.25]

/** Level labels used in keys and results, aligned with `PREFIX_LEVELS`. */
const LEVEL_LABELS: readonly string[] = ['full', '75', '50', '25']

// ---------------------------------------------------------------------------
// Tokenization and hashing
// ---------------------------------------------------------------------------

/**
 * Tokenize a prompt into normalized tokens: lowercase alphanumeric runs.
 * Punctuation and whitespace are separators; runs of digits count as
 * tokens. Deterministic and total — the empty prompt yields `[]`.
 */
export function tokenizePrompt(prompt: string): string[] {
  if (typeof prompt !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'prompt must be a string')
  }
  const lowered = prompt.toLowerCase()
  const tokens: string[] = []
  let current = ''
  for (const ch of lowered) {
    if (isAlnum(ch)) {
      current += ch
    } else if (current.length > 0) {
      tokens.push(current)
      current = ''
    }
  }
  if (current.length > 0) tokens.push(current)
  return tokens
}

/** ASCII alphanumeric test (the tokenizer's whole character class). */
function isAlnum(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x61 && code <= 0x7a)
  )
}

/**
 * The SHA-256 (hex) of the first `count` tokens joined with single spaces.
 * Because tokens cannot contain spaces, the join is injective on token
 * sequences: equal hashes imply identical shared prefixes.
 */
export function hashPrefix(tokens: readonly string[], count: number): string {
  if (!Array.isArray(tokens)) {
    throw new SelfImpulseError('INVALID_INPUT', 'tokens must be an array')
  }
  if (!Number.isInteger(count) || count < 0 || count > tokens.length) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      'count must be an integer between 0 and the token count'
    )
  }
  const slice = tokens.slice(0, count).join(' ')
  return createHash('sha256').update(slice, 'utf8').digest('hex')
}

/**
 * The number of tokens a level covers for a prompt of `total` tokens:
 * `floor(total × level)`. Levels whose count rounds to zero cover nothing
 * and are not keyed.
 */
export function levelTokenCount(total: number, level: number): number {
  if (!Number.isInteger(total) || total < 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'total must be a non-negative integer')
  }
  if (!Number.isFinite(level) || level <= 0 || level > 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'level must be a number in (0, 1]')
  }
  return Math.floor(total * level)
}

/**
 * The full cache key: model-scoped, level-scoped, prefix-hashed. Prefixes
 * are per-model — provider prompt caches do not transfer between models,
 * and neither does this one.
 */
export function prefixCacheKey(model: string, level: number, hash: string): string {
  if (typeof model !== 'string' || model.length === 0 || model.length > 128) {
    throw new SelfImpulseError('INVALID_INPUT', 'model must be 1..128 chars')
  }
  if (!Number.isFinite(level) || level <= 0 || level > 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'level must be a number in (0, 1]')
  }
  if (typeof hash !== 'string' || hash.length !== 64) {
    throw new SelfImpulseError('INVALID_INPUT', 'hash must be a 64-char SHA-256 hex string')
  }
  return `${model}|${level}|${hash}`
}

// ---------------------------------------------------------------------------
// Entries and results
// ---------------------------------------------------------------------------

/** One cached prefix: the quantized prefix of one recorded prompt. */
export interface PrefixCacheEntry {
  /** The full cache key (model|level|hash). */
  key: string
  /** The model whose prompt this prefix came from. */
  model: string
  /** The quantization fraction (1, 0.75, 0.5 or 0.25). */
  level: number
  /** Tokens this prefix covers (`floor(recordedTokens × level)`). */
  tokenCount: number
  /** Blended micros per token from the seeding receipt. */
  perTokenMicros: number
  /** Epoch ms when the entry was recorded (TTL anchor). */
  recordedAtMs: number
  /** Epoch ms of the last access (LRU anchor). */
  lastAccessMs: number
}

/** What a successful lookup returns. */
export interface PrefixLookupResult {
  /** The cache key that hit. */
  key: string
  /** The quantization level that hit (1, 0.75, 0.5 or 0.25). */
  level: number
  /** Tokens covered by the matched prefix. */
  tokensSaved: number
  /** Micros saved by this hit, at the entry's blended rate. */
  microsSaved: number
}

// ---------------------------------------------------------------------------
// The cache
// ---------------------------------------------------------------------------

/** Construction options for {@link PrefixCache}. */
export interface PrefixCacheOptions {
  /** Maximum retained entries (LRU bound). Default 256. */
  maxEntries?: number
  /** Entry time-to-live in ms, anchored at record time. Default 30 min. */
  ttlMs?: number
  /** Injectable clock (epoch ms); defaults to `Date.now`. */
  clock?: () => number
}

/**
 * The SHA-256 multi-level prompt prefix cache with LRU and TTL eviction.
 *
 * Lookup semantics (longest level first): the cache answers with the first
 * of the lookup prompt's own level keys that is present and unexpired; a
 * hit returns the matched entry's token count and the savings at its
 * blended rate. Every lookup — hit or miss — is counted; `stats()`
 * reports the running totals as a wire-shaped `PrefixCacheStats`.
 *
 * Record semantics: one call seeds up to four entries (one per level whose
 * quantized count is ≥ 1) from a completed inference's receipt, deriving
 * the blended per-token rate from the real cost. Re-recording the same
 * prefix refreshes its rate and recency instead of duplicating it.
 */
export class PrefixCache {
  readonly #maxEntries: number
  readonly #ttlMs: number
  readonly #clock: () => number
  /** Insertion-ordered map: first key = least recently used. */
  readonly #entries: Map<string, PrefixCacheEntry>
  #hits: number
  #misses: number
  #tokensSaved: number
  #microsSaved: number

  constructor(opts: PrefixCacheOptions = {}) {
    const maxEntries = opts.maxEntries ?? DEFAULT_PREFIX_MAX_ENTRIES
    const ttlMs = opts.ttlMs ?? DEFAULT_PREFIX_TTL_MS
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'maxEntries must be a positive integer')
    }
    if (!Number.isInteger(ttlMs) || ttlMs < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'ttlMs must be a positive integer')
    }
    if (opts.clock !== undefined && typeof opts.clock !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'clock must be a function')
    }
    this.#maxEntries = maxEntries
    this.#ttlMs = ttlMs
    this.#clock = opts.clock ?? Date.now
    this.#entries = new Map()
    this.#hits = 0
    this.#misses = 0
    this.#tokensSaved = 0
    this.#microsSaved = 0
  }

  /**
   * Look the prompt up under `model`, longest level first. Returns the
   * matched prefix (with tokens saved and micros saved at the entry's
   * blended rate) or `null` on a miss. Counts the hit/miss, books the
   * savings, refreshes the hit entry's LRU recency, and sweeps expired
   * entries before matching.
   */
  lookup(model: string, prompt: string): PrefixLookupResult | null {
    this.#assertModel(model)
    if (typeof prompt !== 'string') {
      throw new SelfImpulseError('INVALID_INPUT', 'prompt must be a string')
    }
    this.sweep()
    const tokens = tokenizePrompt(prompt)
    for (let i = 0; i < PREFIX_LEVELS.length; i++) {
      const level = PREFIX_LEVELS[i]
      const count = levelTokenCount(tokens.length, level)
      if (count < 1) continue
      const hash = hashPrefix(tokens, count)
      const key = prefixCacheKey(model, level, hash)
      const entry = this.#entries.get(key)
      if (entry === undefined) continue
      // Refresh LRU recency: delete + re-insert moves the key to the end.
      this.#entries.delete(key)
      entry.lastAccessMs = this.#clock()
      this.#entries.set(key, entry)

      const microsSaved = Math.floor(
        entry.tokenCount * entry.perTokenMicros * (1 - PREFIX_CACHE_HIT_COST_FRACTION)
      )
      this.#hits += 1
      this.#tokensSaved += entry.tokenCount
      this.#microsSaved += microsSaved
      return { key, level, tokensSaved: entry.tokenCount, microsSaved }
    }
    this.#misses += 1
    return null
  }

  /**
   * Seed the cache from a completed inference receipt: the model, the
   * normalized prompt tokens (from `tokenizePrompt` of the prompt that
   * ran) and the total cost the receipt billed. Derives the blended
   * per-token rate and inserts one entry per quantization level (levels
   * that cover zero tokens are skipped). Re-recording an existing prefix
   * refreshes its rate and recency. Evicts beyond `maxEntries`, least
   * recently used first, after sweeping expired entries.
   */
  record(model: string, promptTokens: readonly string[], outputCostMicros: number): void {
    this.#assertModel(model)
    if (!Array.isArray(promptTokens)) {
      throw new SelfImpulseError('INVALID_INPUT', 'promptTokens must be an array of tokens')
    }
    for (const token of promptTokens) {
      if (typeof token !== 'string' || token.length === 0) {
        throw new SelfImpulseError('INVALID_INPUT', 'promptTokens must be non-empty strings')
      }
    }
    if (!Number.isInteger(outputCostMicros) || outputCostMicros < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'outputCostMicros must be a non-negative integer')
    }
    this.sweep()
    if (promptTokens.length === 0) return

    const perTokenMicros = outputCostMicros / promptTokens.length
    const now = this.#clock()
    for (let i = 0; i < PREFIX_LEVELS.length; i++) {
      const level = PREFIX_LEVELS[i]
      const count = levelTokenCount(promptTokens.length, level)
      if (count < 1) continue
      const hash = hashPrefix(promptTokens, count)
      const key = prefixCacheKey(model, level, hash)
      const entry: PrefixCacheEntry = {
        key,
        model,
        level,
        tokenCount: count,
        perTokenMicros,
        recordedAtMs: now,
        lastAccessMs: now
      }
      // Refresh, never duplicate.
      this.#entries.delete(key)
      this.#entries.set(key, entry)
    }
    this.#enforceCapacity()
  }

  /**
   * Remove every entry whose TTL has lapsed (recordedAtMs + ttlMs is in
   * the past). Called on every lookup and record — expiry is lazy, so no
   * timers are needed and a cold cache costs nothing.
   *
   * @returns the number of entries swept.
   */
  sweep(): number {
    const now = this.#clock()
    let swept = 0
    for (const [key, entry] of this.#entries) {
      if (now - entry.recordedAtMs >= this.#ttlMs) {
        this.#entries.delete(key)
        swept++
      }
    }
    return swept
  }

  /**
   * The running statistics as the wire-shaped `PrefixCacheStats`:
   * retained entries, hit/miss counts, tokens and micros saved, and the
   * hit rate (hits / lookups; exactly 0 when nothing was looked up yet).
   */
  stats(): PrefixCacheStats {
    const lookups = this.#hits + this.#misses
    const hitRate = lookups === 0 ? 0 : this.#hits / lookups
    return {
      entries: this.#entries.size,
      hits: this.#hits,
      misses: this.#misses,
      tokensSaved: this.#tokensSaved,
      microsSaved: this.#microsSaved,
      hitRate
    }
  }

  /**
   * A defensive copy of the entry for `key` (or `null`), mostly for
   * audits and tests. Does not count as an access and does not refresh
   * recency.
   */
  entry(key: string): PrefixCacheEntry | null {
    const found = this.#entries.get(key)
    if (found === undefined) return null
    return { ...found }
  }

  /** The number of entries currently retained. */
  size(): number {
    return this.#entries.size
  }

  /** Drop every entry and reset all counters. Real empty state, not a stub. */
  clear(): void {
    this.#entries.clear()
    this.#hits = 0
    this.#misses = 0
    this.#tokensSaved = 0
    this.#microsSaved = 0
  }

  /** Evict least-recently-used entries until within `maxEntries`. */
  #enforceCapacity(): void {
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next()
      if (oldest.done === true) return
      this.#entries.delete(oldest.value)
    }
  }

  /** Validate a model id (cache keys are per-model). */
  #assertModel(model: string): void {
    if (typeof model !== 'string' || model.length === 0 || model.length > 128) {
      throw new SelfImpulseError('INVALID_INPUT', 'model must be 1..128 chars')
    }
  }
}

/**
 * The human label for a quantization level — `full`, `75`, `50` or `25`.
 * Exported for logs and tests; aligned with `PREFIX_LEVELS`.
 */
export function levelLabel(level: number): string {
  const idx = PREFIX_LEVELS.indexOf(level)
  if (idx === -1) {
    throw new SelfImpulseError('INVALID_INPUT', `unknown level ${level}`)
  }
  return LEVEL_LABELS[idx]
}
