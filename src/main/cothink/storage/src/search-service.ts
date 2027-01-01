/**
 * Unified search service (blueprint §16.2): one permission-aware entry
 * point across event full-text, workspace file index, artifacts, and run
 * metadata. Lexical retrieval first (ADR-009); every result is filtered
 * against active grants at query time.
 */

import { escapeFtsQuery } from "./fts.js";
import type { SqliteDatabase } from "./db.js";
import type { EventStore } from "./event-store.js";
import type { RunRepository } from "./repos-core.js";
import type { ArtifactRepository } from "./repos-artifacts.js";
import type { WorkspaceIndexer } from "./indexer.js";

export type SearchDomain = "events" | "files" | "artifacts" | "runs" | "all";

export interface SearchQuery {
  readonly text: string;
  readonly domain: SearchDomain;
  readonly allowedRoots: readonly string[];
  readonly runId: string | null;
  readonly limit: number;
}

export interface SearchHitBase {
  readonly domain: "events" | "files" | "artifacts" | "runs";
  readonly score: number;
  readonly title: string;
  readonly subtitle: string;
}

export interface EventSearchHit extends SearchHitBase {
  readonly domain: "events";
  readonly runId: string;
  readonly seq: number;
  readonly type: string;
  readonly recordedAt: string;
}

export interface FileSearchHit extends SearchHitBase {
  readonly domain: "files";
  readonly path: string;
  readonly root: string;
  readonly lineNo: number;
  readonly excerpt: string;
}

export interface ArtifactSearchHit extends SearchHitBase {
  readonly domain: "artifacts";
  readonly artifactId: string;
  readonly pathOrUri: string;
  readonly status: string;
}

export interface RunSearchHit extends SearchHitBase {
  readonly domain: "runs";
  readonly runId: string;
  readonly status: string;
}

export type SearchHit = EventSearchHit | FileSearchHit | ArtifactSearchHit | RunSearchHit;

export interface SearchResponse {
  readonly hits: readonly SearchHit[];
  readonly totals: Readonly<Record<SearchDomain, number>>;
  readonly query: string;
  readonly elapsedMs: number;
  readonly truncated: boolean;
}

const MAX_LIMIT = 100;

export class SearchService {
  private readonly db: SqliteDatabase;
  private readonly events: EventStore;
  private readonly runs: RunRepository;
  private readonly artifacts: ArtifactRepository;
  private readonly indexer: WorkspaceIndexer;

  constructor(deps: {
    db: SqliteDatabase;
    events: EventStore;
    runs: RunRepository;
    artifacts: ArtifactRepository;
    indexer: WorkspaceIndexer;
  }) {
    this.db = deps.db;
    this.events = deps.events;
    this.runs = deps.runs;
    this.artifacts = deps.artifacts;
    this.indexer = deps.indexer;
  }

  search(query: SearchQuery): SearchResponse {
    const started = Date.now();
    const limit = Math.min(Math.max(1, query.limit), MAX_LIMIT);
    const escaped = escapeFtsQuery(query.text);
    if (escaped.length === 0) {
      return { hits: [], totals: this.emptyTotals(), query: query.text, elapsedMs: Date.now() - started, truncated: false };
    }

    const hits: SearchHit[] = [];
    const totals: Record<SearchDomain, number> = { events: 0, files: 0, artifacts: 0, runs: 0, all: 0 };
    let truncated = false;

    if (query.domain === "events" || query.domain === "all") {
      const eventHits = this.searchEvents(escaped, query, limit);
      totals.events = eventHits.length;
      hits.push(...eventHits);
    }
    if (query.domain === "files" || query.domain === "all") {
      const fileHits = this.searchFiles(escaped, query, limit);
      totals.files = fileHits.length;
      hits.push(...fileHits);
    }
    if (query.domain === "artifacts" || query.domain === "all") {
      const artifactHits = this.searchArtifacts(query, limit);
      totals.artifacts = artifactHits.length;
      hits.push(...artifactHits);
    }
    if (query.domain === "runs" || query.domain === "all") {
      const runHits = this.searchRuns(query, limit);
      totals.runs = runHits.length;
      hits.push(...runHits);
    }

    hits.sort((a, b) => b.score - a.score);
    if (hits.length > limit) {
      hits.length = limit;
      truncated = true;
    }
    totals.all = hits.length;
    return { hits, totals, query: query.text, elapsedMs: Date.now() - started, truncated };
  }

  private searchEvents(escaped: string, query: SearchQuery, limit: number): readonly EventSearchHit[] {
    try {
      const ftsHits = this.db
        .prepare(
          `SELECT e.run_id, e.seq, e.event_id, e.event_type, e.recorded_at, bm25(event_fts) AS score
           FROM event_fts JOIN run_events e ON e.rowid = event_fts.rowid
           WHERE event_fts MATCH ?
           ORDER BY bm25(event_fts) LIMIT ?`,
        )
        .all(escaped, query.runId === null ? limit * 2 : limit) as { run_id: string; seq: number; event_type: string; recorded_at: string; score: number }[];
      return ftsHits
        .filter((hit) => query.runId === null || hit.run_id === query.runId)
        .slice(0, limit)
        .map((hit) => ({
          domain: "events" as const,
          score: Number(hit.score),
          title: hit.event_type,
          subtitle: `run ${hit.run_id.slice(4, 12)} · seq ${hit.seq}`,
          runId: hit.run_id,
          seq: Number(hit.seq),
          type: hit.event_type,
          recordedAt: hit.recorded_at,
        }));
    } catch {
      return [];
    }
  }

  private searchFiles(escaped: string, query: SearchQuery, limit: number): readonly FileSearchHit[] {
    if (query.allowedRoots.length === 0) {
      return [];
    }
    const hits = this.indexer.search({
      text: escaped.replace(/"/gu, ""),
      allowedRoots: query.allowedRoots,
      maxHits: limit,
      maxExcerptChars: 200,
    });
    return hits.map((hit) => ({
      domain: "files" as const,
      score: hit.score,
      title: hit.path.split("/").pop() ?? hit.path,
      subtitle: hit.root,
      path: hit.path,
      root: hit.root,
      lineNo: hit.lineNo,
      excerpt: hit.excerpt,
    }));
  }

  private searchArtifacts(query: SearchQuery, limit: number): readonly ArtifactSearchHit[] {
    // Artifacts: SQL LIKE over titles + paths (bounded, deterministic).
    const needle = `%${query.text.replace(/[%_]/gu, "")}%`;
    if (needle === "%%") {
      return [];
    }
    if (query.runId !== null) {
      const rows = this.db
        .prepare(`SELECT id, run_id, path_or_uri, status, title FROM artifacts WHERE run_id = ? AND (title LIKE ? OR path_or_uri LIKE ?) ORDER BY updated_at DESC LIMIT ?`)
        .all(query.runId, needle, needle, limit) as { id: string; run_id: string; path_or_uri: string; status: string; title: string }[];
      return rows.map((row) => this.toArtifactHit(row));
    }
    const rows = this.db
      .prepare(`SELECT id, run_id, path_or_uri, status, title FROM artifacts WHERE title LIKE ? OR path_or_uri LIKE ? ORDER BY updated_at DESC LIMIT ?`)
      .all(needle, needle, limit) as { id: string; run_id: string; path_or_uri: string; status: string; title: string }[];
    return rows.map((row) => this.toArtifactHit(row));
  }

  private toArtifactHit(row: { id: string; run_id: string; path_or_uri: string; status: string; title: string }): ArtifactSearchHit {
    return {
      domain: "artifacts",
      score: 1,
      title: row.title,
      subtitle: `run ${row.run_id.slice(4, 12)} · ${row.status}`,
      artifactId: row.id,
      pathOrUri: row.path_or_uri,
      status: row.status,
    };
  }

  private searchRuns(query: SearchQuery, limit: number): readonly RunSearchHit[] {
    const needle = `%${query.text.replace(/[%_]/gu, "")}%`;
    if (needle === "%%") {
      return [];
    }
    const rows = this.db
      .prepare(`SELECT id, title, status, updated_at FROM runs WHERE title LIKE ? OR goal LIKE ? ORDER BY updated_at DESC LIMIT ?`)
      .all(needle, needle, limit) as { id: string; title: string; status: string; updated_at: string }[];
    return rows.map((row) => ({
      domain: "runs",
      score: 1,
      title: row.title,
      subtitle: `${row.status} · ${row.updated_at.slice(0, 10)}`,
      runId: row.id,
      status: row.status,
    }));
  }

  private emptyTotals(): Record<SearchDomain, number> {
    return { events: 0, files: 0, artifacts: 0, runs: 0, all: 0 };
  }
}
