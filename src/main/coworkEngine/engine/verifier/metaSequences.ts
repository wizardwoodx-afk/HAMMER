/**
 * Action-sequence mining — the "repeated procedures" half of the meta
 * horizon (Spec §5.4, table row 3: "repeated procedures -> new skills (U2)").
 *
 * Given the `step.dispatched` tool chains of many runs (failed AND
 * successful — skills come from what works), find contiguous action chains
 * of length 2..6 that repeat across runs, rank them by `support * length`
 * and drop chains subsumed by a longer kept chain.
 *
 * ALGORITHM (suffix-map enumeration, documented):
 * For every run chain `a1..an` and every suffix start `i`, every window
 * `a[i..i+L)` (L in 2..6) is a PREFIX OF A SUFFIX. A single map keyed by
 * `L + separator + joined-window` therefore indexes every window of every
 * run exactly once — the classic generalized-suffix-array trick reduced to
 * a hash map, which is exact (no collisions across lengths thanks to the
 * length-prefixed key) and O(totalDispatches * maxLen) — for realistic runs
 * (hundreds of dispatches) this is microseconds.
 *
 * Determinism: same inputs → same output ordering (ranking tiebreaks on the
 * chain's joined key). No model calls, no randomness — the meta loop must
 * be free and offline (Spec §5.3: mining over recorded logs, never re-calls).
 */

import { orderedLedgerEvents } from "./types";
import type { LedgerEventInput, SkillOutline } from "./types";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Parse boundary — local mirror of `step.dispatched`
// ---------------------------------------------------------------------------
// SAFETY: payloads arrive as `unknown` from foreign ledgers; malformed
// entries are skipped (a run with a corrupt dispatch event still contributes
// its intact prefix to mining).

const StepDispatchedShape = z.object({
  stepId: z.string().min(1),
  attempt: z.number().int(),
  tool: z.string().min(1),
  boundArgsDigest: z.string(),
});

// ---------------------------------------------------------------------------
// Chain building
// ---------------------------------------------------------------------------

/**
 * One run's contribution to sequence mining.
 */
export interface SequenceRunInput {
  runId: string;
  /** That run's ledger events (any order; seq-sorted internally). */
  events: readonly LedgerEventInput[];
}

/**
 * Build a run's action chain: the `tool` of every `step.dispatched` event in
 * ledger (seq) order. Retried steps contribute their tool once per dispatch —
 * retries are real actions and their repetition is exactly the flakiness
 * signal mining wants to see.
 *
 * @param events - The run's ledger events.
 * @returns The ordered tool names, possibly empty.
 */
export function buildActionChain(events: readonly LedgerEventInput[]): string[] {
  const chain: string[] = [];
  for (const ev of orderedLedgerEvents(events)) {
    if (ev.type !== "step.dispatched") continue;
    const parsed = StepDispatchedShape.safeParse(ev.payload);
    if (!parsed.success) continue; // SAFETY: skip malformed foreign payload
    chain.push(parsed.data.tool);
  }
  return chain;
}

// ---------------------------------------------------------------------------
// Mining options and results
// ---------------------------------------------------------------------------

/** Tuning knobs for {@link mineActionSequences}; all fields optional. */
export interface SequenceMiningOptions {
  /** Min chain length (default 2 — single actions are not procedures). */
  minLength?: number;
  /** Max chain length (default 6 per the mining contract). */
  maxLength?: number;
  /** Min total occurrences across runs (default 2). */
  minSupport?: number;
  /** Min distinct runs (default 2 — intra-run loops are not cross-run skills). */
  minRuns?: number;
  /** Max returned chains (default 8 — proposal queue stays reviewable). */
  maxResults?: number;
  /** Drop retry-echo chains (default true — see {@link isRetryEcho}). */
  dropRetryEchoes?: boolean;
}

/** A mined repeated action chain. */
export interface MinedSequence {
  /** The contiguous tool chain, in execution order. */
  chain: string[];
  /** Total occurrences across all runs. */
  support: number;
  /** Distinct runs containing the chain (sorted). */
  runIds: string[];
  /** Ranking score: `support * chain.length`. */
  score: number;
}

/** Unit separator for window keys — cannot appear in tool names. */
const KEY_SEPARATOR = "\u001f";
/** Defaults mirroring the mining contract. */
const DEFAULTS = { minLength: 2, maxLength: 6, minSupport: 2, minRuns: 2, maxResults: 8 } as const;

/**
 * Whether a chain is a RETRY ECHO: every element the same tool. A chain like
 * `[shell.run, shell.run]` with cross-run support usually means two runs
 * each retried a flaky command once — flakiness, not a reusable procedure.
 * Echoes are dropped from skill mining by default (option below).
 *
 * @param chain - The candidate chain.
 */
export function isRetryEcho(chain: readonly string[]): boolean {
  if (chain.length < 2) return false;
  const first = chain[0]!;
  return chain.every((tool) => tool === first);
}

/** Render a chain for logs and proposals: `fs.read -> llm.extract -> fs.write`. */
export function describeChain(chain: readonly string[]): string {
  return chain.join(" -> ");
}

/**
 * Mine repeated contiguous action chains across runs.
 *
 * Steps:
 * 1. Build each run's dispatch chain ({@link buildActionChain}).
 * 2. Index every length-2..6 window of every chain in the suffix map.
 * 3. Keep windows with support ≥ `minSupport` across ≥ `minRuns` distinct runs.
 * 4. Rank by `support * length` (desc), then length (desc), then key (asc).
 * 5. Dedupe subsumed chains: a candidate is dropped when an already-kept
 *    chain CONTAINS it as a contiguous subsequence AND its run set is a
 *    subset of the kept chain's run set (it carries no extra information).
 * 6. Slice to `maxResults`.
 *
 * @param runs - The runs to mine (failed and successful alike).
 * @param options - Tuning knobs; defaults implement the contract above.
 * @returns Ranked chains, best first; empty when nothing repeats.
 * @example
 * ```ts
 * const mined = mineActionSequences([
 *   { runId: "r1", events: dispatched([...]) },
 *   { runId: "r2", events: dispatched([...]) },
 * ]);
 * mined[0]?.chain; // e.g. ["fs.read", "llm.extract", "fs.write"]
 * ```
 */
export function mineActionSequences(
  runs: readonly SequenceRunInput[],
  options: SequenceMiningOptions = {},
): MinedSequence[] {
  const minLength = clampInt(options.minLength, DEFAULTS.minLength, 2, 16);
  const maxLength = clampInt(options.maxLength, DEFAULTS.maxLength, minLength, 64);
  const minSupport = clampInt(options.minSupport, DEFAULTS.minSupport, 2, 1_000);
  const minRuns = clampInt(options.minRuns, DEFAULTS.minRuns, 2, 1_000);
  const maxResults = clampInt(options.maxResults, DEFAULTS.maxResults, 1, 1_000);
  const dropRetryEchoes = options.dropRetryEchoes ?? true;

  // 1. Chains per run; runs with no dispatches contribute nothing.
  const chains: Array<{ runId: string; chain: string[] }> = [];
  for (const run of runs) {
    if (!run.runId) continue;
    const chain = buildActionChain(run.events);
    if (chain.length >= minLength) chains.push({ runId: run.runId, chain });
  }
  if (chains.length < minRuns) return [];

  // 2. Suffix-map enumeration: every window is a prefix of some suffix.
  interface WindowEntry {
    chain: string[];
    occurrences: number;
    runIds: Set<string>;
  }
  const windows = new Map<string, WindowEntry>();
  for (const { runId, chain } of chains) {
    for (let start = 0; start < chain.length; start += 1) {
      const suffix = chain.length - start;
      for (let length = minLength; length <= maxLength; length += 1) {
        if (length > suffix) break;
        const window = chain.slice(start, start + length);
        const key = `${length}${KEY_SEPARATOR}${window.join(KEY_SEPARATOR)}`;
        const entry = windows.get(key);
        if (entry) {
          entry.occurrences += 1;
          entry.runIds.add(runId);
        } else {
          windows.set(key, { chain: window, occurrences: 1, runIds: new Set([runId]) });
        }
      }
    }
  }

  // 3. Filter by support and distinct-run floors (+ the retry-echo guard).
  const candidates: MinedSequence[] = [];
  for (const entry of windows.values()) {
    if (entry.occurrences < minSupport) continue;
    if (entry.runIds.size < minRuns) continue;
    if (dropRetryEchoes && isRetryEcho(entry.chain)) continue;
    candidates.push({
      chain: entry.chain,
      support: entry.occurrences,
      runIds: [...entry.runIds].sort(),
      score: entry.occurrences * entry.chain.length,
    });
  }

  // 4. Deterministic ranking.
  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.chain.length !== a.chain.length) return b.chain.length - a.chain.length;
    const aKey = a.chain.join(KEY_SEPARATOR);
    const bKey = b.chain.join(KEY_SEPARATOR);
    return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
  });

  // 5. Dedupe subsumed chains (longer, wider chains win).
  const kept: MinedSequence[] = [];
  for (const candidate of candidates) {
    const subsumed = kept.some(
      (keeper) =>
        isContiguousSubsequence(candidate.chain, keeper.chain) &&
        isSubset(candidate.runIds, keeper.runIds),
    );
    if (!subsumed) kept.push(candidate);
    if (kept.length >= maxResults) break;
  }
  return kept;
}

/**
 * Whether `needle` occurs as a CONTIGUOUS subsequence of `haystack`.
 *
 * @param needle - Candidate sub-chain.
 * @param haystack - Longer chain to search within.
 */
export function isContiguousSubsequence(needle: readonly string[], haystack: readonly string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  const limit = haystack.length - needle.length;
  for (let start = 0; start <= limit; start += 1) {
    let matched = true;
    for (let i = 0; i < needle.length; i += 1) {
      if (haystack[start + i] !== needle[i]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

/** Whether every element of `small` occurs in `large` (both sorted unique). */
function isSubset(small: readonly string[], large: readonly string[]): boolean {
  const largeSet = new Set(large);
  return small.every((id) => largeSet.has(id));
}

/** Sanitize an integer option into `[min, max]` with a documented default. */
function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  return Math.min(max, Math.max(min, rounded));
}

// ---------------------------------------------------------------------------
// Skill outlines (U2 capture handoff)
// ---------------------------------------------------------------------------

/**
 * Turn a mined sequence into a {@link SkillOutline} — the structured input
 * for the U2 capture pipeline (`skills/capture.ts` renders the SKILL.md,
 * runs the fixture eval, then queues it for approval). Purpose strings are
 * generated per tool family so the outline is self-explanatory before any
 * model touches it.
 *
 * @param sequence - A mined repeated chain.
 * @returns The skill outline (name, description, steps, provenance).
 */
export function sequenceToSkillOutline(sequence: MinedSequence): SkillOutline {
  const name = slugifySkillName(sequence.chain);
  const purposes = sequence.chain.map((tool) => stepPurpose(tool));
  return {
    name,
    description: `Repeated ${sequence.chain.length}-step procedure (${describeChain(sequence.chain)}) observed ${sequence.support} times across ${sequence.runIds.length} runs`,
    steps: sequence.chain.map((tool, index) => ({ tool, purpose: purposes[index] ?? "perform step" })),
    provenance: { runIds: [...sequence.runIds], support: sequence.support },
  };
}

/** Deterministic skill name from the chain: `read-extract-write`. */
function slugifySkillName(chain: readonly string[]): string {
  const parts = chain.map((tool) => {
    const dot = tool.lastIndexOf(".");
    const leaf = dot >= 0 ? tool.slice(dot + 1) : tool;
    return leaf.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase();
  });
  const slug = parts.filter(Boolean).join("-").slice(0, 48);
  return slug || "repeated-procedure";
}

/** Family-aware purpose line for one step of an outline. */
function stepPurpose(tool: string): string {
  if (tool.startsWith("fs.read") || tool.startsWith("fs.list")) return "gather the needed file contents";
  if (tool.startsWith("fs.write") || tool.startsWith("fs.patch")) return "produce or update the target artifact";
  if (tool.startsWith("llm.")) return "transform or judge the gathered content";
  if (tool.startsWith("shell.")) return "execute the verification command";
  if (tool.startsWith("git.")) return "capture or inspect version-control state";
  if (tool.startsWith("web.")) return "retrieve the external input";
  if (tool.startsWith("explore.")) return "locate the relevant workspace targets";
  return `run ${tool}`;
}
