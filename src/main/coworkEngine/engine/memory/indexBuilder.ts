/**
 * The workspace memory index — a materialized in-memory vector index
 * (Spec §3.3 / F3).
 *
 * Retrieval can hit the store on every query, but the runtime hot path
 * (per-turn memory injection) prefers a snapshot: load once, search
 * locally, refresh when the record count changes. Change detection is BY
 * COUNT — the cheap, deterministic signal (a same-count edit is not
 * detected; callers who need certainty pass `force: true`). This trade is
 * documented and deliberate: memory writes are rare compared to turns, and
 * the memory system factory wires `refresh()` after every write anyway.
 *
 * Scope policy: the index materializes WORKSPACE + ORG records. Run-scoped
 * records are excluded — run memory is the event log, not an index (the
 * Retriever covers run-scope lookups when a caller explicitly asks).
 */

import { embed, rankBySimilarity, type SimilarityHit } from "../shared/embeddings";
import type { MemoryRecordData, MemoryStore } from "../storage/ports";
import { formatMemoryDigestLine } from "./recorder";
import type {
  Clock,
  MemoryDigestLine,
  MemoryKind,
  MemoryScope,
} from "./types";

// ---------------------------------------------------------------------------
// Index entries
// ---------------------------------------------------------------------------

/** One materialized index row (record minus provenance timestamps). */
export interface WorkspaceIndexEntry {
  /** Content-addressed record id (`mem_…`). */
  id: string;
  /** Record kind. */
  kind: MemoryKind;
  /** Record scope (always `workspace` or `org` in this index). */
  scope: MemoryScope;
  /** Full record content (digesting happens at line formatting). */
  content: string;
  /** Local deterministic embedding (computed when the record lacked one). */
  embedding: number[];
}

/** Result of a refresh call. */
export interface RefreshResult {
  /** True when entries were rebuilt. */
  changed: boolean;
  /** Size of the index after the call. */
  size: number;
  /** True when the rebuild was skipped (count unchanged, no force). */
  skipped: boolean;
}

// ---------------------------------------------------------------------------
// The index
// ---------------------------------------------------------------------------

/**
 * In-memory vector index over workspace + org memory.
 *
 * Construct via {@link buildWorkspaceIndex} (which performs the initial
 * build) or directly when a lazy first build is wanted.
 */
export class WorkspaceIndex {
  private readonly store: MemoryStore;
  private readonly clock: Clock;
  private entries: WorkspaceIndexEntry[] = [];
  private lastCount = -1;
  private builtAt = "";

  constructor(store: MemoryStore, clock: Clock) {
    this.store = store;
    this.clock = clock;
  }

  /** Number of materialized entries. */
  get size(): number {
    return this.entries.length;
  }

  /** ISO timestamp of the last successful rebuild ("" before the first). */
  get refreshedAt(): string {
    return this.builtAt;
  }

  /**
   * Snapshot of the materialized entries (defensive copy — callers may
   * sort/slice freely without corrupting the index).
   */
  snapshot(): readonly WorkspaceIndexEntry[] {
    return [...this.entries];
  }

  /**
   * Refresh the index from the store.
   *
   * Loads all records with embeddings, filters to workspace/org scopes,
   * and — unless `force` — skips the rebuild when the usable record count
   * is unchanged since the last build (count-based change detection).
   * Records that arrive without an embedding are embedded here, locally
   * and deterministically, so a mixed-provenance store still searches.
   *
   * @param options - `force` rebuilds even when the count is unchanged.
   * @returns the refresh outcome.
   */
  async refresh(options: { force?: boolean } = {}): Promise<RefreshResult> {
    const records = await this.store.listWithEmbeddings();
    const usable = records.filter(
      (record) => record.scope !== "run" && record.content.trim().length > 0,
    );
    if (!options.force && usable.length === this.lastCount) {
      return { changed: false, size: this.entries.length, skipped: true };
    }
    this.entries = usable.map(toEntry);
    this.lastCount = usable.length;
    this.builtAt = this.clock();
    return { changed: true, size: this.entries.length, skipped: false };
  }

  /**
   * Search the index for the top-k entries most similar to a query.
   *
   * Pure local compute over the snapshot — no store I/O, no model calls.
   * An empty index returns an empty array (never throws).
   *
   * @param query - the search query.
   * @param k - maximum hits (default 5).
   * @returns similarity-ranked entries, best first.
   */
  search(query: string, k = 5): SimilarityHit<WorkspaceIndexEntry>[] {
    if (this.entries.length === 0) return [];
    const queryVector = embed(query);
    return rankBySimilarity(queryVector, this.entries, (entry) => entry.embedding, k);
  }

  /**
   * Search and format the hits as prompt digest lines (same rendering as
   * the Retriever — one format everywhere the model sees memory).
   *
   * @param query - the search query.
   * @param k - maximum hits.
   * @returns digest lines, best first.
   */
  digestLines(query: string, k = 5): MemoryDigestLine[] {
    return this.search(query, k).map((hit) => formatMemoryDigestLine(toRecordShape(hit.item)));
  }

  /**
   * Kind histogram of the index (diagnostics: what is the workspace
   * remembering?).
   *
   * @returns kind → count, deterministic key order.
   */
  kindCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const entry of this.entries) {
      counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
    }
    return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
  }
}

/** Map a store record to an index entry (embedding computed when missing). */
function toEntry(record: MemoryRecordData): WorkspaceIndexEntry {
  return {
    id: record.id,
    kind: record.kind,
    scope: record.scope,
    content: record.content,
    embedding: record.embedding ?? embed(record.content),
  };
}

/** Map an index entry back to the record shape digest formatting expects. */
function toRecordShape(entry: WorkspaceIndexEntry): MemoryRecordData {
  return {
    id: entry.id,
    kind: entry.kind,
    content: entry.content,
    scope: entry.scope,
    embedding: entry.embedding,
    source: { runId: "index" },
    createdAt: "",
  };
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Build a workspace memory index (initial build included).
 *
 * @param store - the memory store to materialize from.
 * @param clock - injectable clock for the `refreshedAt` timestamp.
 * @returns the built index, ready for `search`.
 */
export async function buildWorkspaceIndex(
  store: MemoryStore,
  clock: Clock,
): Promise<WorkspaceIndex> {
  const index = new WorkspaceIndex(store, clock);
  await index.refresh({ force: true });
  return index;
}
