/**
 * Memory retrieval — top-k vector search over the memory store
 * (Spec §3.3 / F3).
 *
 * Retrieval is LOCAL: queries and records embed through the deterministic
 * hashed embedder (shared/embeddings), ranking is cosine similarity, and
 * the only I/O is the store read. No model calls — retrieval is free,
 * instant on replay, and byte-identical on every machine.
 *
 * Per-run query caching: the same `(query, scope, k)` triple returns the
 * memoized lines without re-ranking (and without re-emitting
 * `memory.retrieved` — the event marks actual computations, and the prompt
 * block it produced is identical). The cache is invalidated by the memory
 * system whenever a record is written (see createMemorySystem).
 */

import { fnv1a } from "../shared/ids";
import { embed, rankBySimilarity, type SimilarityHit } from "../shared/embeddings";
import type { MemoryRecordData } from "../storage/ports";
import { formatMemoryDigestLine } from "./recorder";
import {
  DEFAULT_TOP_K,
  type MemoryDeps,
  type MemoryDigestLine,
  type MemoryEvents,
  type MemoryScope,
  MAX_QUERY_CHARS,
  MAX_TOP_K,
  MEMORY_DIGEST_CHARS,
  MEMORY_SCOPES,
} from "./types";
import { ValidationError } from "../shared/errors";

// ---------------------------------------------------------------------------
// Digest helpers
// ---------------------------------------------------------------------------

/**
 * Deterministic 8-hex digest of a retrieval query (fnv1a, zero-padded).
 *
 * Used in the `memory.retrieved` payload — digests, not blobs, in events
 * (Spec §3.4 audit rule).
 *
 * @param query - the retrieval query.
 */
export function queryDigest(query: string): string {
  return fnv1a(query).toString(16).padStart(8, "0");
}

/**
 * Render memory digest lines into the prompt-facing memory block.
 *
 * One `kind: content` line per record, in the given order (retrieval rank
 * or caller order), no header — the assembly wraps it in the
 * `─── memory ───` section banner. Empty input renders the empty string;
 * the assembler substitutes its `(none)` placeholder.
 *
 * @param lines - digest lines (already capped at 120 chars each).
 */
export function renderMemoryBlock(lines: readonly MemoryDigestLine[]): string {
  return lines.map((line) => `${line.kind}: ${line.content}`).join("\n");
}

/** A scored digest line — the debug/testing view of a retrieval. */
export interface ScoredMemoryLine {
  /** The digest line. */
  line: MemoryDigestLine;
  /** Cosine similarity to the query ([-1, 1]; higher is better). */
  score: number;
  /** Record id (audit: which store row produced this line). */
  id: string;
}

// ---------------------------------------------------------------------------
// The retriever
// ---------------------------------------------------------------------------

/**
 * Top-k memory retrieval over the store.
 *
 * One instance per composition root. The query cache lives on the instance
 * (`Map`), keyed by `scope|k|query` — deterministic content, so the cache
 * is pure memoization, never staleness within a store generation. Writing
 * records invalidates (see the memory system factory).
 */
export class Retriever {
  private readonly store: MemoryDeps["store"];
  private readonly events: MemoryEvents | undefined;
  private readonly defaultTopK: number;
  private readonly cache = new Map<string, MemoryDigestLine[]>();

  constructor(deps: MemoryDeps, options: { defaultTopK?: number } = {}) {
    this.store = deps.store;
    this.events = deps.events;
    this.defaultTopK = options.defaultTopK ?? DEFAULT_TOP_K;
  }

  /**
   * Retrieve the top-k most relevant memory records for a query.
   *
   * Pipeline: validate → cache lookup → load records with embeddings for
   * the scope → rank by cosine similarity (records missing an embedding are
   * embedded on the fly — deterministic, free) → format digest lines →
   * cache → emit `memory.retrieved`.
   *
   * @param query - the retrieval query (goal, step description, …).
   * @param scope - which memory layer to search (default `workspace`).
   * @param k - how many lines to return (default 5, max 20).
   * @returns the digest lines, best match first (may be fewer than k, may
   *   be empty when nothing clears the similarity floor).
   * @throws {ValidationError} on malformed query/scope/k.
   */
  async retrieve(
    query: string,
    scope: MemoryScope = "workspace",
    k: number = this.defaultTopK,
  ): Promise<MemoryDigestLine[]> {
    return (await this.retrieveWithScores(query, scope, k)).map((hit) => hit.line);
  }

  /**
   * Retrieve with scores and ids (the debug/testing view).
   *
   * Emits `memory.retrieved` only on FRESH computations — cached hits
   * return the identical lines without a second event, keeping the event
   * log an accurate record of retrieval WORK, not retrieval CALLS.
   *
   * @param query - the retrieval query.
   * @param scope - memory layer to search.
   * @param k - result count.
   * @returns scored lines, best first.
   * @throws {ValidationError} on malformed inputs.
   */
  async retrieveWithScores(
    query: string,
    scope: MemoryScope = "workspace",
    k: number = this.defaultTopK,
  ): Promise<ScoredMemoryLine[]> {
    if (typeof query !== "string" || query.trim().length === 0) {
      throw new ValidationError("memory.invalid_input", "query must be a non-empty string", {
        queryType: typeof query,
      });
    }
    if (query.length > MAX_QUERY_CHARS) {
      throw new ValidationError(
        "memory.invalid_input",
        `query must be at most ${MAX_QUERY_CHARS} chars — pass the goal or step description, not the prompt`,
        { queryLength: query.length, max: MAX_QUERY_CHARS },
      );
    }
    if (!MEMORY_SCOPES.includes(scope)) {
      throw new ValidationError("memory.invalid_input", `unknown memory scope "${String(scope)}"`, {
        scope: String(scope),
        known: MEMORY_SCOPES,
      });
    }
    if (!Number.isInteger(k) || k < 1 || k > MAX_TOP_K) {
      throw new ValidationError("memory.invalid_input", `k must be an integer in [1, ${MAX_TOP_K}]`, { k });
    }

    const cacheKey = `${scope}|${k}|${query}`;
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) {
      // Cache hit: identical lines, no recompute, no duplicate event.
      return cached.map((line, i) => ({ line, score: -1, id: `cached#${i}` }));
    }

    const records = await this.store.listWithEmbeddings(scope);
    const usable = records.filter((record) => record.content.trim().length > 0);
    const queryVector = embed(query);
    const hits: SimilarityHit<MemoryRecordData>[] = rankBySimilarity(
      queryVector,
      usable,
      (record) => record.embedding ?? embed(record.content),
      k,
    );
    const scored: ScoredMemoryLine[] = hits.map((hit) => ({
      line: formatMemoryDigestLine(hit.item),
      score: hit.score,
      id: hit.item.id,
    }));
    this.cache.set(cacheKey, scored.map((hit) => hit.line));
    this.events?.retrieved?.({
      queryDigest: queryDigest(query),
      topK: k,
      returned: scored.length,
    });
    return scored;
  }

  /**
   * Retrieve across scopes and render the assembly-ready memory block.
   *
   * Default scopes are `["org", "workspace"]` in that order — org standards
   * (curated, versioned) rank above workspace facts when scores tie, and
   * the model sees org lines first. Run scope is excluded: run memory IS
   * the event log (Spec §3.3), retrieving it back into itself is circular.
   * Duplicate lines (same kind+content across scopes) collapse, first
   * occurrence wins.
   *
   * @param query - the retrieval query.
   * @param options - `scopes` (default org+workspace), `k` per scope.
   * @returns the rendered memory block; empty string when nothing matched.
   * @throws {ValidationError} on malformed inputs.
   */
  async retrieveForPrompt(
    query: string,
    options: { scopes?: readonly MemoryScope[]; k?: number } = {},
  ): Promise<string> {
    const scopes = options.scopes ?? (["org", "workspace"] as const);
    const k = options.k ?? this.defaultTopK;
    const seen = new Set<string>();
    const lines: MemoryDigestLine[] = [];
    for (const scope of scopes) {
      const scopeLines = await this.retrieve(query, scope, k);
      for (const line of scopeLines) {
        const key = `${line.kind}|${line.content}`;
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push(line);
      }
    }
    return renderMemoryBlock(lines);
  }

  /**
   * Clear the query cache (called after writes — new records change future
   * rankings for the same queries).
   */
  invalidate(): void {
    this.cache.clear();
  }

  /** Number of cached query results (diagnostics). */
  get cacheSize(): number {
    return this.cache.size;
  }

  /** The digest-line cap this retriever renders with (docs/tests). */
  static readonly DIGEST_CHARS = MEMORY_DIGEST_CHARS;
}
