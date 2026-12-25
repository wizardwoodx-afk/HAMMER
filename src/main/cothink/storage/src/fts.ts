/**
 * FTS5 index management with safe query escaping (blueprint §3.2, ADR-009).
 *
 * The index stores searchable text per event rowid. Queries are escaped into
 * quoted FTS5 terms so user/model text can never inject FTS syntax.
 */

import { StorageError, type SqliteDatabase } from "./db.js";

const STOPWORDS = new Set(["the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with", "is", "are"]);

export interface FtsHit {
  readonly rowid: number;
  readonly score: number;
}

/** Escape a query into FTS5 quoted terms; supports trailing prefix `*`. */
export function escapeFtsQuery(input: string, maxTerms = 12): string {
  const terms = input
    .split(/\s+/u)
    .map((term) => term.trim())
    .filter((term) => term.length > 0 && term.length <= 64)
    .filter((term) => !STOPWORDS.has(term.toLowerCase()))
    .slice(0, maxTerms);
  const quoted = terms.map((term) => {
    const wantsPrefix = term.endsWith("*");
    const bare = wantsPrefix ? term.slice(0, -1) : term;
    const safe = bare.replace(/"/gu, '""');
    if (safe.length === 0) {
      return null;
    }
    return wantsPrefix ? `"${safe}"*` : `"${safe}"`;
  });
  return quoted.filter((term) => term !== null).join(" ");
}

export interface EventFts {
  index(rowid: number, text: string): void;
  update(rowid: number, text: string): void;
  remove(rowid: number): void;
  search(query: string, limit: number): readonly FtsHit[];
  removeAllForRows(rowids: readonly number[]): void;
  count(): number;
  optimize(): void;
}

export function createFts(db: SqliteDatabase, tableName: string = "event_fts"): EventFts {
  const insertStmt = () => db.prepare(`INSERT INTO ${tableName} (rowid, searchable_text) VALUES (?, ?)`);
  const updateStmt = () => db.prepare(`UPDATE ${tableName} SET searchable_text = ? WHERE rowid = ?`);
  const deleteStmt = () => db.prepare(`DELETE FROM ${tableName} WHERE rowid = ?`);

  return {
    index(rowid: number, text: string): void {
      const existing = db.prepare(`SELECT rowid FROM ${tableName} WHERE rowid = ?`).get(rowid);
      if (existing !== undefined) {
        updateStmt().run(text, rowid);
      } else {
        insertStmt().run(rowid, text);
      }
    },
    update(rowid: number, text: string): void {
      const result = updateStmt().run(text, rowid);
      if (Number(result.changes) === 0) {
        insertStmt().run(rowid, text);
      }
    },
    remove(rowid: number): void {
      deleteStmt().run(rowid);
    },
    search(query: string, limit: number): readonly FtsHit[] {
      const escaped = escapeFtsQuery(query);
      if (escaped.length === 0) {
        return [];
      }
      let rows: unknown[];
      try {
        rows = db
          .prepare(
            `SELECT rowid, bm25(${tableName}) AS score FROM ${tableName} WHERE ${tableName} MATCH ? ORDER BY bm25(${tableName}) LIMIT ?`,
          )
          .all(escaped, limit) as { rowid: number; score: number }[];
      } catch (error) {
        throw new StorageError("storage/serialization-failed", `fts query rejected: ${(error as Error).message}`);
      }
      return rows.map((row) => ({ rowid: Number((row as { rowid: number }).rowid), score: Number((row as { score: number }).score) }));
    },
    removeAllForRows(rowids: readonly number[]): void {
      const stmt = deleteStmt();
      for (const rowid of rowids) {
        stmt.run(rowid);
      }
    },
    count(): number {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${tableName}`).get() as { n: number };
      return Number(row.n);
    },
    optimize(): void {
      db.exec(`INSERT INTO ${tableName}(${tableName}) VALUES('optimize')`);
    },
  };
}

/** Build the searchable text for an event envelope. */
export function eventSearchableText(parts: {
  eventType: string;
  recordedAt: string;
  payloadText: string;
}): string {
  return [
    parts.eventType,
    parts.recordedAt,
    parts.payloadText.replace(/\s+/gu, " ").slice(0, 4000),
  ].join(" ");
}
