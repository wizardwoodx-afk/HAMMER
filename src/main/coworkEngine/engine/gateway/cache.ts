// Prompt cache accounting: prefix-stability estimation when unreported.
/**
 * Prompt-cache accounting for the gateway (Spec §5.5 U5: "the gateway
 * records cached vs uncached tokens; the cost dashboard shows hit rate").
 *
 * Providers that do not report `cachedInputTokens` (the bundled ZAI
 * deployment among them) still SERVE from a prompt cache when the request
 * prefix is stable. This module estimates the cached share from prefix
 * stability:
 *
 * - A call's **stable prefix** is everything BEFORE the last user message —
 *   the system prompt, earlier turns, tool results (Spec §5.5: per-turn
 *   changes touch only the tail).
 * - When `req.cacheGroup` matches a recent call's cacheGroup in the same run
 *   AND the assembled prefix is byte-identical (compare `stableStringify` of
 *   the prefix), the previous prefix's token estimate becomes the cached
 *   input estimate; otherwise 0.
 * - A per-run ring of the last 8 `{cacheGroup, prefix, prefixTokens}` calls
 *   keeps matching local and memory bounded.
 *
 * The estimate NEVER overrides provider-reported numbers — the gateway uses
 * the provider value when present (see `call.ts`). Data for
 * `economics.cache_ratio` events is returned in the {@link CacheEstimate}
 * and {@link CacheSnapshot} structs; the CALLER emits events (this module is
 * pure accounting, no event side effects — documented separation).
 */

import type { ChatMessage } from "../shared/gateway";
import { contentFingerprint, stableStringify } from "../shared/json";
import { estimateTokens } from "../shared/text";

/** Ring capacity: how many recent calls per run participate in matching. */
export const CACHE_RING_SIZE = 8;

/** Marker for calls without an explicit cacheGroup (per-run default group). */
export const DEFAULT_CACHE_GROUP = "(default)";

// ---------------------------------------------------------------------------
// Structs
// ---------------------------------------------------------------------------

/** The estimate returned by {@link PromptCacheAccounting.observe}. */
export interface CacheEstimate {
  /** Estimated cached input tokens for THIS call (0 when no prefix match). */
  cachedInputTokens: number;
  /** Tokens of the stable prefix (potential cache payload). */
  prefixTokens: number;
  /** True when a recent call in the run matched group + identical prefix. */
  matched: boolean;
  /** Ring slot the match came from (−1 when unmatched) — hit-recency signal. */
  matchedAtSlot: number;
  /** Estimated total input tokens of this call (the ratio denominator). */
  totalInputTokens: number;
  /** `cachedInputTokens / totalInputTokens` clamped to [0,1]. */
  ratio: number;
  /** Cheap digest of the stable prefix (diagnostics / prompt-diff tooling). */
  prefixDigest: string;
  /** The cacheGroup in effect (explicit or the per-run default marker). */
  cacheGroup: string;
}

/** Aggregated per-run cache view (economics.cache_ratio-shaped). */
export interface CacheSnapshot {
  /** Calls observed for the run. */
  calls: number;
  /** Calls whose prefix matched a recent predecessor. */
  matchedCalls: number;
  /** Σ estimated cached input tokens. */
  cached: number;
  /** Σ estimated total input tokens. */
  total: number;
  /** `cached / total` in [0,1] (0 when no traffic). */
  ratio: number;
}

/** Per-cacheGroup aggregate (the economics dashboard groups by column). */
export interface CacheGroupStats {
  /** The cacheGroup (or the per-run default marker). */
  cacheGroup: string;
  calls: number;
  matchedCalls: number;
  cached: number;
  total: number;
  ratio: number;
}

/** A ring entry as surfaced to prompt-diff tooling (no full prefix text). */
export interface RecentPrefixView {
  /** Position in the ring (0 = oldest kept). */
  slot: number;
  cacheGroup: string;
  /** FNV-style digest of the stable prefix (13 hex chars). */
  digest: string;
  /** Token estimate of the prefix. */
  prefixTokens: number;
  /** Monotonic observation ordinal — shows ring recency at a glance. */
  observedAt: number;
}

/** One ring slot: what we remember about a recent call. */
interface RingEntry {
  cacheGroup: string;
  /** `stableStringify` of the prefix — byte-equality is the match rule. */
  prefixStable: string;
  /** Digest of `prefixStable` (cheap pre-filter + diagnostics). */
  digest: string;
  /** Token estimate of the prefix text (the cached share when matched). */
  prefixTokens: number;
  /** Monotonic observation ordinal (diagnostics / LRU debugging). */
  observedAt: number;
}

/** Per-run state: the ring plus aggregate counters. */
interface RunCacheState {
  ring: RingEntry[];
  calls: number;
  matchedCalls: number;
  cachedTotal: number;
  inputTotal: number;
  /** Monotonic counter for `observedAt` stamps. */
  clock: number;
  /** Per-group aggregates. */
  groups: Map<string, { calls: number; matchedCalls: number; cached: number; total: number }>;
}

function newRunState(): RunCacheState {
  return {
    ring: [],
    calls: 0,
    matchedCalls: 0,
    cachedTotal: 0,
    inputTotal: 0,
    clock: 0,
    groups: new Map(),
  };
}

// ---------------------------------------------------------------------------
// Prefix assembly
// ---------------------------------------------------------------------------

/**
 * Assemble the stable prefix of a call: all messages BEFORE the last user
 * message. When the conversation has no user turn the prefix is empty (a
 * single-turn prompt has nothing stable to reuse).
 *
 * @param messages - the call's messages
 * @returns the prefix messages (possibly empty; never includes the tail)
 */
export function stablePrefix(messages: readonly ChatMessage[]): ChatMessage[] {
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") {
      lastUser = i;
      break;
    }
  }
  if (lastUser <= 0) return [];
  return messages.slice(0, lastUser);
}

/** Token estimate of a message list's contents. */
function tokensOf(messages: readonly ChatMessage[]): number {
  let total = 0;
  for (const msg of messages) total += estimateTokens(msg.content);
  return total;
}

// ---------------------------------------------------------------------------
// The accounting engine
// ---------------------------------------------------------------------------

/**
 * Prompt-cache accounting for the gateway.
 *
 * One instance serves all runs; state is keyed by runId and strictly
 * bounded (8 ring entries + 5 counters per run).
 */
export class PromptCacheAccounting {
  private readonly runs = new Map<string, RunCacheState>();

  /**
   * Observe a call: estimate its cached input share from prefix stability
   * and record it in the run's ring for future matches.
   *
   * Called for EVERY gateway call (even when the provider reports cached
   * tokens) — the ring must stay warm; the estimate is only a fallback.
   *
   * @param runId - run scope
   * @param cacheGroup - the call's cacheGroup (undefined → per-run default)
   * @param messages - the call's messages
   * @returns the estimate; `cachedInputTokens` is 0 when no match
   */
  observe(
    runId: string,
    cacheGroup: string | undefined,
    messages: readonly ChatMessage[],
  ): CacheEstimate {
    const state = this.stateFor(runId);
    const group = cacheGroup ?? DEFAULT_CACHE_GROUP;
    const prefix = stablePrefix(messages);
    const prefixStable = stableStringify(prefix);
    const digest = contentFingerprint(prefix);
    const prefixTokens = tokensOf(prefix);
    const totalInputTokens = Math.max(1, tokensOf(messages));

    // Match: newest-first scan of the ring for the same cacheGroup with a
    // byte-identical stable prefix (digest pre-filter, then full compare).
    let matched = false;
    let cachedInputTokens = 0;
    let matchedAtSlot = -1;
    for (let i = state.ring.length - 1; i >= 0; i--) {
      const entry = state.ring[i]!;
      if (entry.cacheGroup !== group) continue;
      if (entry.digest !== digest) continue;
      if (entry.prefixStable !== prefixStable) continue;
      matched = true;
      cachedInputTokens = entry.prefixTokens;
      matchedAtSlot = i;
      break;
    }

    // Record this call in the ring (append; trim to capacity).
    state.clock += 1;
    state.ring.push({ cacheGroup: group, prefixStable, digest, prefixTokens, observedAt: state.clock });
    while (state.ring.length > CACHE_RING_SIZE) state.ring.shift();

    // Aggregates: run-wide and per-group.
    state.calls += 1;
    if (matched) state.matchedCalls += 1;
    state.cachedTotal += cachedInputTokens;
    state.inputTotal += totalInputTokens;
    const groupStats = state.groups.get(group) ?? { calls: 0, matchedCalls: 0, cached: 0, total: 0 };
    groupStats.calls += 1;
    if (matched) groupStats.matchedCalls += 1;
    groupStats.cached += cachedInputTokens;
    groupStats.total += totalInputTokens;
    state.groups.set(group, groupStats);

    return {
      cachedInputTokens,
      prefixTokens,
      matched,
      matchedAtSlot,
      totalInputTokens,
      ratio: matched ? Math.min(1, cachedInputTokens / totalInputTokens) : 0,
      prefixDigest: digest,
      cacheGroup: group,
    };
  }

  /**
   * Aggregated cache view for a run — economics.cache_ratio-shaped data the
   * CALLER emits as an event. This is the ESTIMATE view (provider-reported
   * numbers live in the budget ledger's entries; the gateway reconciles).
   *
   * @param runId - run scope
   * @returns the snapshot, or undefined when the run has no observed calls
   */
  snapshot(runId: string): CacheSnapshot | undefined {
    const state = this.runs.get(runId);
    if (!state || state.calls === 0) return undefined;
    return {
      calls: state.calls,
      matchedCalls: state.matchedCalls,
      cached: state.cachedTotal,
      total: state.inputTotal,
      ratio: state.inputTotal > 0 ? state.cachedTotal / state.inputTotal : 0,
    };
  }

  /**
   * Per-cacheGroup aggregates for a run, sorted by cached tokens descending
   * (the economics dashboard's "which prompt family caches well" view).
   *
   * @param runId - run scope
   * @returns one row per group; empty array when the run is unknown
   */
  groups(runId: string): CacheGroupStats[] {
    const state = this.runs.get(runId);
    if (!state) return [];
    return [...state.groups.entries()]
      .map(([cacheGroup, s]) => ({
        cacheGroup,
        calls: s.calls,
        matchedCalls: s.matchedCalls,
        cached: s.cached,
        total: s.total,
        ratio: s.total > 0 ? s.cached / s.total : 0,
      }))
      .sort((a, b) => b.cached - a.cached || a.cacheGroup.localeCompare(b.cacheGroup));
  }

  /**
   * The current ring contents for a run, digest-only (never the full prefix
   * text — prompt content stays out of diagnostics surfaces). Prompt-diff
   * tooling compares digests across turns to explain hit-rate changes.
   *
   * @param runId - run scope
   * @returns the retained ring entries, oldest kept first
   */
  recentPrefixes(runId: string): RecentPrefixView[] {
    const state = this.runs.get(runId);
    if (!state) return [];
    return state.ring.map((entry, slot) => ({
      slot,
      cacheGroup: entry.cacheGroup,
      digest: entry.digest,
      prefixTokens: entry.prefixTokens,
      observedAt: entry.observedAt,
    }));
  }

  /** Number of runs tracked (diagnostics / tests). */
  get runCount(): number {
    return this.runs.size;
  }

  /** Fetch-or-create per-run state. */
  private stateFor(runId: string): RunCacheState {
    let state = this.runs.get(runId);
    if (!state) {
      state = newRunState();
      this.runs.set(runId, state);
    }
    return state;
  }
}
