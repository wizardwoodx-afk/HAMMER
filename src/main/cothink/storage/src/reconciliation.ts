/**
 * Reconciliation journal (blueprint §15.1): the durable record of every
 * outcome-unknown invocation. Written BEFORE dispatch (intent), updated
 * after (outcome), consulted at startup (recovery). This is the piece that
 * makes "never assume a write succeeded" auditable.
 */

import { nowIso, type ActionIntentRecord } from "@co-think/contracts";
import type { SqliteDatabase } from "./db.js";

export type JournalEntryState =
  | "dispatched"    // tool call started, outcome unknown
  | "succeeded"     // tool reported success AND post-checks passed
  | "failed"        // tool reported failure
  | "uncertain"     // interrupted/timeout/ambiguous — recovery required
  | "reconciled";   // recovery classified the final outcome

export interface JournalEntry {
  readonly id: string;
  readonly runId: string;
  readonly actionId: string;
  readonly invocationId: string;
  readonly toolId: string;
  readonly targetPathsJson: string;
  readonly argsDigest: string;
  readonly state: JournalEntryState;
  readonly dispatchedAt: string;
  readonly settledAt: string | null;
  readonly postCheck: string | null;
  readonly note: string | null;
}

export interface PostCheckSpec {
  readonly kind: "local-hash" | "local-exists" | "remote-none" | "none";
  readonly expectedHash: string | null;
  readonly path: string | null;
}

export class ReconciliationJournalService {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  /** Record dispatch intent BEFORE the tool runs. */
  recordDispatch(input: {
    readonly id: string;
    readonly runId: string;
    readonly actionId: string;
    readonly invocationId: string;
    readonly toolId: string;
    readonly targets: readonly string[];
    readonly argsDigest: string;
    readonly postCheck: PostCheckSpec;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO reconciliation_journal
         (id, run_id, action_id, tool_id, state_json, created_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        input.invocationId,
        input.runId,
        input.actionId,
        input.toolId,
        JSON.stringify({
          targets: input.targets,
          argsDigest: input.argsDigest,
          postCheck: input.postCheck,
          invocationId: input.invocationId,
          state: "dispatched",
          dispatchedAt: nowIso(),
        }),
        nowIso(),
      );
  }

  /** Settle a dispatched entry with the tool's reported outcome. */
  settle(invocationId: string, state: Extract<JournalEntryState, "succeeded" | "failed" | "uncertain">, note: string | null): void {
    const existing = this.entry(invocationId);
    if (existing === null) {
      return;
    }
    this.db
      .prepare(`UPDATE reconciliation_journal SET state_json = ?, resolved_at = ? WHERE id = ?`)
      .run(
        JSON.stringify({
          ...JSON.parse(existing.stateJson),
          state,
          settledAt: nowIso(),
          note: note === null ? null : note.slice(0, 1000),
        }),
        nowIso(),
        invocationId,
      );
  }

  /** Mark an entry reconciled with the classified final outcome. */
  markReconciled(invocationId: string, outcome: string, note: string | null): void {
    const existing = this.entry(invocationId);
    if (existing === null) {
      return;
    }
    this.db
      .prepare(`UPDATE reconciliation_journal SET state_json = ?, resolved_at = ? WHERE id = ?`)
      .run(
        JSON.stringify({
          ...JSON.parse(existing.stateJson),
          state: "reconciled",
          outcome,
          settledAt: nowIso(),
          note: note === null ? null : note.slice(0, 1000),
        }),
        nowIso(),
        invocationId,
      );
  }

  /** All entries still in dispatched/uncertain state (startup sweep set). */
  unsettled(): readonly JournalEntry[] {
    const rows = this.db
      .prepare(`SELECT id, run_id, action_id, tool_id, state_json, created_at, resolved_at FROM reconciliation_journal`)
      .all() as Record<string, unknown>[];
    return rows
      .map((row) => this.rowToEntry(row))
      .filter((entry) => entry.state === "dispatched" || entry.state === "uncertain");
  }

  entry(invocationId: string): (JournalEntry & { stateJson: string }) | null {
    const row = this.db
      .prepare(`SELECT id, run_id, action_id, tool_id, state_json, created_at, resolved_at FROM reconciliation_journal WHERE id = ?`)
      .get(invocationId) as Record<string, unknown> | undefined;
    return row === undefined ? null : (this.rowToEntry(row) as JournalEntry & { stateJson: string });
  }

  listForRun(runId: string): readonly JournalEntry[] {
    const rows = this.db
      .prepare(`SELECT id, run_id, action_id, tool_id, state_json, created_at, resolved_at FROM reconciliation_journal WHERE run_id = ? ORDER BY created_at`)
      .all(runId) as Record<string, unknown>[];
    return rows.map((row) => this.rowToEntry(row));
  }

  private rowToEntry(row: Record<string, unknown>): JournalEntry {
    const state = JSON.parse(String(row.state_json)) as {
      targets?: string[];
      argsDigest?: string;
      postCheck?: PostCheckSpec;
      invocationId?: string;
      state?: string;
      dispatchedAt?: string;
      settledAt?: string | null;
      note?: string | null;
    };
    return {
      id: String(row.id),
      runId: String(row.run_id),
      actionId: String(row.action_id),
      invocationId: state.invocationId ?? String(row.id),
      toolId: String(row.tool_id),
      targetPathsJson: JSON.stringify(state.targets ?? []),
      argsDigest: state.argsDigest ?? "",
      state: (state.state ?? "dispatched") as JournalEntryState,
      dispatchedAt: state.dispatchedAt ?? String(row.created_at),
      settledAt: state.settledAt ?? null,
      postCheck: state.postCheck ? JSON.stringify(state.postCheck) : null,
      note: state.note ?? null,
    };
  }
}

/**
 * Post-check executor: verifies a tool's claimed success against local
 * filesystem truth. A tool saying "done" is not evidence — this is.
 */
export class PostCheckExecutor {
  private readonly fsHelpers: { existsSync(path: string): boolean; readFileSync(path: string, encoding: "utf8"): string };

  constructor(fsHelpers?: { existsSync(path: string): boolean; readFileSync(path: string, encoding: "utf8"): string }) {
    this.fsHelpers = fsHelpers ?? {
      existsSync: (path) => require("node:fs").existsSync(path),
      readFileSync: (path, encoding) => require("node:fs").readFileSync(path, encoding),
    };
  }

  execute(spec: PostCheckSpec): { passed: boolean; detail: string } {
    switch (spec.kind) {
      case "none":
        return { passed: true, detail: "no post-check declared" };
      case "local-exists": {
        if (spec.path === null) {
          return { passed: false, detail: "post-check missing path" };
        }
        const exists = this.fsHelpers.existsSync(spec.path);
        return { passed: exists, detail: exists ? "target exists" : "target missing after claimed write" };
      }
      case "local-hash": {
        if (spec.path === null || spec.expectedHash === null) {
          return { passed: false, detail: "post-check missing path or hash" };
        }
        if (!this.fsHelpers.existsSync(spec.path)) {
          return { passed: false, detail: "target missing after claimed write" };
        }
        try {
          const { contentHashOfUtf8 } = require("@co-think/contracts") as typeof import("@co-think/contracts");
          const actual = contentHashOfUtf8(this.fsHelpers.readFileSync(spec.path, "utf8"));
          return {
            passed: actual === spec.expectedHash,
            detail: actual === spec.expectedHash ? "hash matches" : `hash mismatch: expected ${spec.expectedHash.slice(7, 19)}, got ${actual.slice(7, 19)}`,
          };
        } catch (error) {
          return { passed: false, detail: `post-check read failed: ${(error as Error).message.slice(0, 120)}` };
        }
      }
      case "remote-none":
        return { passed: true, detail: "remote write: no independent post-check; labeled not-independently-verifiable" };
    }
  }
}

/** Derive the post-check spec from an action's tool and targets. */
export function postCheckForAction(action: ActionIntentRecord, output: Record<string, unknown> | null): PostCheckSpec {
  const path = typeof (action.args as Record<string, unknown>).path === "string"
    ? ((action.args as Record<string, unknown>).path as string)
    : typeof (action.args as Record<string, unknown>).toPath === "string"
      ? ((action.args as Record<string, unknown>).toPath as string)
      : null;
  switch (action.toolId) {
    case "fs.create":
    case "fs.edit":
      return {
        kind: "local-hash",
        expectedHash: typeof output?.newHash === "string" ? output.newHash : null,
        path,
      };
    case "fs.move":
      return { kind: "local-exists", expectedHash: null, path };
    case "fs.delete":
      return { kind: "none", expectedHash: null, path: null };
    case "net.fetch":
      return { kind: "none", expectedHash: null, path: null };
    default:
      if (action.risk === "external-write") {
        return { kind: "remote-none", expectedHash: null, path: null };
      }
      return { kind: "none", expectedHash: null, path: null };
  }
}
