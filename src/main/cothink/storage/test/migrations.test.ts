import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expectedSchemaVersion,
  openDatabase,
  runMigrations,
  type SqliteDatabase,
} from "@co-think/storage";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("runMigrations", () => {
  it("re-checks applied ids inside the transaction when another process wins the race", () => {
    const dir = mkdtempSync(join(tmpdir(), "selfimpulse-migrations-"));
    dirs.push(dir);
    const file = join(dir, "app.db");
    const target = openDatabase({ path: file, synchronous: "OFF" });
    const rival = openDatabase({ path: file, synchronous: "OFF" });

    try {
      let raced = false;
      /* The stale pre-lock snapshot: runMigrations read schema_migrations as
       * empty, then the rival process applied everything before we got the
       * IMMEDIATE write lock. Replaying the DDL would fail (duplicate column,
       * duplicate id); re-reading inside the transaction must skip it all. */
      const racing: SqliteDatabase = {
        prepare: (sql) => target.prepare(sql),
        exec: (sql) => target.exec(sql),
        pragma: (source, params) => target.pragma(source, params),
        close: () => target.close(),
        vacuumInto: (path) => target.vacuumInto(path),
        get inTransaction() {
          return target.inTransaction;
        },
        transactionImmediate: <T,>(fn: () => T): T => {
          if (!raced) {
            raced = true;
            runMigrations(rival, "2026-01-01T00:00:00.000Z");
          }
          return target.transactionImmediate(fn);
        },
      };

      const result = runMigrations(racing, "2026-01-01T00:00:00.000Z");
      expect(result.applied).toEqual([]);
      expect(result.alreadyCurrent).toBe(true);
      expect(result.finalVersion).toBe(expectedSchemaVersion());

      const row = target.prepare(`SELECT MAX(id) AS id FROM schema_migrations`).get() as {
        id: number;
      };
      expect(row.id).toBe(expectedSchemaVersion());
    } finally {
      target.close();
      rival.close();
    }
  });
});
