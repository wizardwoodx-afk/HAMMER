/**
 * Two-tier completion cache wrapped around the routed completion path.
 *
 * The exact tier hashes a stable serialization of the whole request; the
 * semantic tier hashes normalized message bodies for deterministic calls so
 * casing and whitespace differences still dedupe. Hits replay the stored
 * content and model with a zeroed usage object, since the original call
 * already metered its spend.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { LlmUsage } from '../shared/apiContracts';
import { MODEL_ROLES } from '../shared/domainConstants';
import type { CompleteInput, CompleteResult } from './router';
import type { ProviderMessage } from './provider';
import { computeCallCostMicros } from './models';
import { recordTelemetry } from './telemetry';
import type { Result } from './types';

/** Which tier satisfied a lookup; null means passthrough or miss. */
export type CacheTier = 'exact' | 'semantic' | null;

/** Completion result widened with cache provenance. */
export type CachedCompletion = Result<CompleteResult> & {
  readonly cacheHit: boolean;
  readonly cacheTier: CacheTier;
};

/** Introspection snapshot from `completionCache.stats()`. */
export interface CacheStats {
  readonly exactEntries: number;
  readonly semanticEntries: number;
  readonly exactHits: number;
  readonly semanticHits: number;
  readonly misses: number;
  readonly hitRate: number;
  readonly estUsdSavedMicros: number;
}

interface ExactCacheEntry {
  readonly expiresAt: number;
  readonly result: CompleteResult;
  readonly originalUsage: LlmUsage;
}

interface SemanticCacheEntry {
  readonly expiresAt: number;
  readonly result: CompleteResult;
  readonly originalUsage: LlmUsage;
  readonly rawPromptSignature: string;
}

const EXACT_CAP = 256;
const EXACT_TTL_DETERMINISTIC_MS = 30 * 60 * 1000;
const EXACT_TTL_SAMPLED_MS = 5 * 60 * 1000;
const SEMANTIC_CAP = 64;
const SEMANTIC_TTL_MS = 15 * 60 * 1000;
const RAW_SIGNATURE_MAX_CHARS = 16 * 1024;
const BYPASS_MARKER = 'cache: bypass';

const messageGuard = z.object({
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
});

const cacheableInputGuard = z.object({
  messages: z.array(messageGuard).min(1),
  role: z.enum(MODEL_ROLES),
  maxTokens: z.number().int().positive().nullish(),
  temperature: z.number().min(0).max(2).nullish(),
  runId: z.string().nullish(),
});

/** Deterministic JSON serialization with sorted keys and cycle markers. */
function stableSerialize(value: unknown, seen: Set<object>): string {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'undefined') return 'null';
  if (type === 'string') return JSON.stringify(value);
  if (type === 'number' || type === 'boolean') return String(value);
  if (type === 'bigint') return `${String(value)}n`;
  if (type !== 'object') return JSON.stringify(String(value));
  const record = value as Record<string, unknown>;
  if (seen.has(record)) return '"<cycle>"';
  seen.add(record);
  try {
    if (Array.isArray(record)) {
      return `[${record.map((item) => stableSerialize(item, seen)).join(',')}]`;
    }
    const pairs = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key], seen)}`);
    return `{${pairs.join(',')}}`;
  } finally {
    seen.delete(record);
  }
}

/** SHA-256 digest of the stable serialization of a JSON-ish value. */
export function stableHashOf(value: unknown): string {
  return createHash('sha256').update(stableSerialize(value, new Set<object>())).digest('hex');
}

function normalizeForSemantic(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function rawPromptOf(messages: ReadonlyArray<ProviderMessage>): string {
  return messages.map((message) => message.content).join('\n');
}

interface ModelPrice {
  readonly prefix: string;
  readonly inputPerMTokensMicros: number;
  readonly outputPerMTokensMicros: number;
}

/** Longest-prefix-first so shorter slugs cannot shadow longer ones. */
const PRICE_TABLE: ReadonlyArray<ModelPrice> = [
  { prefix: 'claude-sonnet', inputPerMTokensMicros: 1_200_000, outputPerMTokensMicros: 6_000_000 },
  { prefix: 'claude-opus', inputPerMTokensMicros: 5_000_000, outputPerMTokensMicros: 25_000_000 },
  { prefix: 'glm-4.5-air', inputPerMTokensMicros: 100_000, outputPerMTokensMicros: 400_000 },
  { prefix: 'glm-4.6', inputPerMTokensMicros: 600_000, outputPerMTokensMicros: 2_200_000 },
];

const PRICE_FALLBACK: ModelPrice = {
  prefix: '',
  inputPerMTokensMicros: 600_000,
  outputPerMTokensMicros: 2_200_000,
};

function priceForModel(slug: string): ModelPrice {
  return PRICE_TABLE.find((price) => slug.startsWith(price.prefix)) ?? PRICE_FALLBACK;
}

function estimateSavedMicros(model: string, usage: LlmUsage): number {
  const price = priceForModel(model);
  return computeCallCostMicros(
    price.inputPerMTokensMicros,
    price.outputPerMTokensMicros,
    usage.tokensIn,
    usage.tokensOut,
  );
}

function bigramCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (let i = 0; i + 1 < text.length; i += 1) {
    const gram = text.slice(i, i + 2);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  return counts;
}

/** Dice coefficient over multiset character bigrams. */
function diceRatio(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const left = bigramCounts(a);
  const right = bigramCounts(b);
  let intersection = 0;
  let leftTotal = 0;
  for (const count of left.values()) leftTotal += count;
  let rightTotal = 0;
  for (const [gram, count] of right) {
    rightTotal += count;
    const shared = left.get(gram);
    if (shared !== undefined) intersection += Math.min(shared, count);
  }
  const denominator = leftTotal + rightTotal;
  return denominator === 0 ? 0 : (2 * intersection) / denominator;
}

/** Minimal insertion-order LRU with lazy TTL eviction. */
class InsertionOrderLru<T extends { readonly expiresAt: number }> {
  private readonly entries = new Map<string, T>();

  constructor(private readonly cap: number) {}

  get(key: string, now: number): T | null {
    const entry = this.entries.get(key);
    if (entry === undefined) return null;
    if (now >= entry.expiresAt) {
      this.entries.delete(key);
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  set(key: string, entry: T): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > this.cap) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) break;
      this.entries.delete(oldest.value);
    }
  }

  deletePrefix(prefix: string | undefined): number {
    let removed = 0;
    if (prefix === undefined) {
      removed = this.entries.size;
      this.entries.clear();
      return removed;
    }
    const doomed: string[] = [];
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) doomed.push(key);
    }
    for (const key of doomed) {
      this.entries.delete(key);
      removed += 1;
    }
    return removed;
  }

  pruneExpired(now: number): void {
    const doomed: string[] = [];
    for (const [key, entry] of this.entries) {
      if (now >= entry.expiresAt) doomed.push(key);
    }
    for (const key of doomed) this.entries.delete(key);
  }

  get size(): number {
    return this.entries.size;
  }
}

interface CacheCounters {
  exactHits: number;
  semanticHits: number;
  misses: number;
  savedMicros: number;
}

interface CacheState {
  readonly exact: InsertionOrderLru<ExactCacheEntry>;
  readonly semantic: InsertionOrderLru<SemanticCacheEntry>;
  disabled: boolean;
  readonly counters: CacheCounters;
}

interface CacheGlobal {
  __coworkLlmCacheState?: CacheState;
}

const cacheGlobal = globalThis as unknown as CacheGlobal;

function cacheState(): CacheState {
  cacheGlobal.__coworkLlmCacheState ??= {
    exact: new InsertionOrderLru<ExactCacheEntry>(EXACT_CAP),
    semantic: new InsertionOrderLru<SemanticCacheEntry>(SEMANTIC_CAP),
    disabled: false,
    counters: { exactHits: 0, semanticHits: 0, misses: 0, savedMicros: 0 },
  };
  return cacheGlobal.__coworkLlmCacheState;
}

/** Whether a request may touch the cache at all. */
function isCacheable(input: CompleteInput): boolean {
  if (!cacheableInputGuard.safeParse(input).success) return false;
  if (typeof input.runId === 'string' && input.runId.includes('eval')) return false;
  const bypassed = input.messages.some(
    (message) => message.role === 'system' && message.content.includes(BYPASS_MARKER),
  );
  return !bypassed;
}

function isDeterministic(input: CompleteInput): boolean {
  return input.temperature === undefined || input.temperature === 0;
}

function runScopeOf(input: CompleteInput): string {
  return typeof input.runId === 'string' && input.runId.length > 0 ? input.runId : 'global';
}

function hashMaterial(
  input: CompleteInput,
  messages: ReadonlyArray<ProviderMessage>,
): Record<string, unknown> {
  return {
    messages: messages.map((message) => ({ role: message.role, content: message.content })),
    role: input.role,
    maxTokens: input.maxTokens ?? null,
    temperature: input.temperature ?? null,
    route: input.role,
  };
}

function exactKeyOf(input: CompleteInput): string {
  const digest = stableHashOf(hashMaterial(input, input.messages));
  return `run:${runScopeOf(input)}/role:${input.role}/exact:${digest}`;
}

function semanticKeyOf(input: CompleteInput): string {
  const normalized = input.messages.map((message) => ({
    role: message.role,
    content: normalizeForSemantic(message.content),
  }));
  const digest = stableHashOf(hashMaterial(input, normalized));
  return `run:${runScopeOf(input)}/role:${input.role}/sem:${digest}`;
}

/** Replay cached content and model verbatim, with zeroed usage. */
function replayOf(entry: { readonly result: CompleteResult }): CompleteResult {
  return {
    content: entry.result.content,
    usage: { tokensIn: 0, tokensOut: 0, costUsdMicros: 0, model: entry.result.model },
    model: entry.result.model,
  };
}

/** Two-tier completion cache facade. */
export const completionCache = {
  /**
   * Execute `fn` with two-tier caching. A hit never invokes `fn`; an error
   * result is never cached so failures can retry through the failover chain.
   */
  async wrap(
    input: CompleteInput,
    fn: () => Promise<Result<CompleteResult>>,
  ): Promise<CachedCompletion> {
    const state = cacheState();
    if (state.disabled || !isCacheable(input)) {
      const outcome = await fn();
      return { ...outcome, cacheHit: false, cacheTier: null };
    }

    const now = Date.now();

    const exactKey = exactKeyOf(input);
    const exactHit = state.exact.get(exactKey, now);
    if (exactHit !== null) {
      state.counters.exactHits += 1;
      const saved = estimateSavedMicros(exactHit.result.model, exactHit.originalUsage);
      state.counters.savedMicros += saved;
      recordTelemetry(input.runId ?? null, 'cache_hit', {
        tier: 'exact',
        model: exactHit.result.model,
        estSavedUsdMicros: saved,
      });
      return {
        ok: true,
        value: replayOf(exactHit),
        cacheHit: true,
        cacheTier: 'exact',
      };
    }

    if (input.temperature === 0) {
      const semanticKey = semanticKeyOf(input);
      const semanticHit = state.semantic.get(semanticKey, now);
      if (semanticHit !== null) {
        const rawSignature = rawPromptOf(input.messages).slice(0, RAW_SIGNATURE_MAX_CHARS);
        const matchRatio = diceRatio(rawSignature, semanticHit.rawPromptSignature);
        state.counters.semanticHits += 1;
        const saved = estimateSavedMicros(semanticHit.result.model, semanticHit.originalUsage);
        state.counters.savedMicros += saved;
        recordTelemetry(input.runId ?? null, 'cache_hit', {
          tier: 'semantic',
          model: semanticHit.result.model,
          matchRatio: Number(matchRatio.toFixed(4)),
          estSavedUsdMicros: saved,
        });
        return {
          ok: true,
          value: replayOf(semanticHit),
          cacheHit: true,
          cacheTier: 'semantic',
        };
      }
    }

    state.counters.misses += 1;
    const outcome = await fn();
    if (outcome.ok) {
      const deterministic = isDeterministic(input);
      const ttl = deterministic ? EXACT_TTL_DETERMINISTIC_MS : EXACT_TTL_SAMPLED_MS;
      state.exact.set(exactKey, {
        expiresAt: Date.now() + ttl,
        result: outcome.value,
        originalUsage: outcome.value.usage,
      });
      if (input.temperature === 0) {
        state.semantic.set(semanticKeyOf(input), {
          expiresAt: Date.now() + SEMANTIC_TTL_MS,
          result: outcome.value,
          originalUsage: outcome.value.usage,
          rawPromptSignature: rawPromptOf(input.messages).slice(0, RAW_SIGNATURE_MAX_CHARS),
        });
      }
    }
    return { ...outcome, cacheHit: false, cacheTier: null };
  },

  /** Snapshot of live entry counts and cumulative counters. */
  stats(): CacheStats {
    const state = cacheState();
    const now = Date.now();
    state.exact.pruneExpired(now);
    state.semantic.pruneExpired(now);
    const hits = state.counters.exactHits + state.counters.semanticHits;
    const lookups = hits + state.counters.misses;
    return {
      exactEntries: state.exact.size,
      semanticEntries: state.semantic.size,
      exactHits: state.counters.exactHits,
      semanticHits: state.counters.semanticHits,
      misses: state.counters.misses,
      hitRate: lookups === 0 ? 0 : hits / lookups,
      estUsdSavedMicros: state.counters.savedMicros,
    };
  },

  /** Drop entries whose key starts with `prefix` (all entries when omitted). */
  invalidate(prefix?: string): number {
    const state = cacheState();
    return state.exact.deletePrefix(prefix) + state.semantic.deletePrefix(prefix);
  },

  /** Operator switch: when disabled, `wrap` is a pure passthrough. */
  setDisabled(disabled: boolean): void {
    cacheState().disabled = disabled;
  },

  /** Whether the cache is currently disabled. */
  isDisabled(): boolean {
    return cacheState().disabled;
  },
} as const;
