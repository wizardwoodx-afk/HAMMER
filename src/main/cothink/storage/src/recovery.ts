/**
 * Startup reconciliation and the coordinator lock (blueprint §15.3, CW-014).
 *
 * On launch the engine: acquires a local coordinator lock (preventing two
 * instances from executing the same journaled intent), marks executing
 * actions as interrupted/uncertain rather than failed, flags local
 * file-write conflicts by comparing content hashes, invalidates expired
 * approvals, and opens recovery cards. It never performs an unattended
 * external write just because the app restarted.
 */

import {
  nowIso,
  transitionRun,
  isTerminalRunStatus,
  type RunRecord,
  type ApprovalRecord,
  type IsoTimestamp,
} from "@co-think/contracts";
import { assertSchemaCurrent, expectedSchemaVersion } from "./migrations.js";
import type { SqliteDatabase } from "./db.js";
import type { SqliteEventStore } from "./event-store.js";
import type { RunRepository, ActionIntentRepository } from "./repos-core.js";
import type { InvocationRepository } from "./repos-artifacts.js";
import type { RecoveryCardRepository } from "./repos-artifacts.js";
import type { SqliteApprovalStore } from "./repos-policy.js";
import { isExpired } from "@co-think/contracts";

const COORDINATOR_LOCK_KEY = "coordinator-lock";
const LOCK_STALE_MS = 10 * 60 * 1000;

export interface CoordinatorLockInfo {
  readonly instanceId: string;
  readonly acquiredAt: string;
  readonly pid: number;
}

export class CoordinatorLockError extends Error {
  constructor(readonly heldBy: CoordinatorLockInfo) {
    super(`coordinator lock held by another instance (pid ${heldBy.pid} since ${heldBy.acquiredAt})`);
    this.name = "CoordinatorLockError";
  }
}

export class CoordinatorLock {
  private readonly db: SqliteDatabase;
  readonly instanceId: string;

  constructor(db: SqliteDatabase, instanceId: string) {
    this.db = db;
    this.instanceId = instanceId;
  }

  acquire(now: IsoTimestamp): void {
    const row = this.db.prepare(`SELECT value_json FROM settings WHERE key = ?`).get(COORDINATOR_LOCK_KEY) as
      | { value_json: string }
      | undefined;
    if (row !== undefined) {
      const existing = parseLock(row.value_json);
      const age = Date.parse(now) - Date.parse(existing.acquiredAt);
      const foreignProcessAlive = existing.pid === process.pid || isProcessAlive(existing.pid);
      if (age < LOCK_STALE_MS && foreignProcessAlive) {
        throw new CoordinatorLockError(existing);
      }
    }
    const info: CoordinatorLockInfo = { instanceId: this.instanceId, acquiredAt: now, pid: process.pid };
    this.db
      .prepare(
        `INSERT INTO settings (key, value_json) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      )
      .run(COORDINATOR_LOCK_KEY, JSON.stringify(info));
  }

  release(): void {
    const row = this.db.prepare(`SELECT value_json FROM settings WHERE key = ?`).get(COORDINATOR_LOCK_KEY) as
      | { value_json: string }
      | undefined;
    if (row === undefined) {
      return;
    }
    const existing = parseLock(row.value_json);
    if (existing.instanceId === this.instanceId || existing.pid === process.pid) {
      this.db.prepare(`DELETE FROM settings WHERE key = ?`).run(COORDINATOR_LOCK_KEY);
    }
  }

  current(): CoordinatorLockInfo | null {
    const row = this.db.prepare(`SELECT value_json FROM settings WHERE key = ?`).get(COORDINATOR_LOCK_KEY) as
      | { value_json: string }
      | undefined;
    return row === undefined ? null : parseLock(row.value_json);
  }
}

/**
 * A lock is reclaimable when the recorded process no longer exists. Without
 * this check, a crash leaves the app permanently degraded until the stale
 * window expires.
 */
function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parseLock(raw: string): CoordinatorLockInfo {
  const parsed: unknown = JSON.parse(raw);
  if (parsed !== null && typeof parsed === "object") {
    const candidate = parsed as Record<string, unknown>;
    return {
      instanceId: String(candidate.instanceId ?? "unknown"),
      acquiredAt: String(candidate.acquiredAt ?? nowIso()),
      pid: Number(candidate.pid ?? -1),
    };
  }
  return { instanceId: "unknown", acquiredAt: nowIso(), pid: -1 };
}

export interface ReconciliationSummary {
  interruptedRuns: string[];
  uncertainActions: { actionId: string; toolId: string; outcome: string }[];
  expiredApprovals: number;
  conflictCards: number;
  reopenedRuns: string[];
}

export interface ReconciliationDeps {
  readonly db: SqliteDatabase;
  readonly events: SqliteEventStore;
  readonly runs: RunRepository;
  readonly actions: ActionIntentRepository;
  readonly invocations: InvocationRepository;
  readonly cards: RecoveryCardRepository;
  readonly approvals: SqliteApprovalStore;
  readonly localReconciler?: LocalWriteReconciler;
}

export interface LocalWriteReconciler {
  /** Compare the target's current state against recorded intent. */
  classify(actionToolId: string, argsJson: string): "original" | "intended" | "conflict" | "missing";
}

/**
 * Startup reconciliation. Runs must already exist in storage; schema must be
 * current. Emits run.interrupted / run.reconciled events and recovery cards.
 */
export function reconcileStartup(deps: ReconciliationDeps, now: IsoTimestamp): ReconciliationSummary {
  assertSchemaCurrent(deps.db);
  if (expectedSchemaVersion() === 0) {
    throw new Error("no migrations defined");
  }
  const summary: ReconciliationSummary = {
    interruptedRuns: [],
    uncertainActions: [],
    expiredApprovals: 0,
    conflictCards: 0,
    reopenedRuns: [],
  };

  const activeRuns = deps.runs.listNonterminal();
  for (const run of activeRuns) {
    if (isTerminalRunStatus(run.status)) {
      continue;
    }
    try {
      deps.events.assertNoGaps(run.id);
    } catch {
      // A detected gap is corruption: keep the run interrupted and surface it.
      openCard(deps.cards, run, "interrupted-tool", "Event log gap detected during startup; run paused for review.", ["ask-user"], now);
      continue;
    }
    const executing = deps.actions.listByStatus(run.id, "executing");
    const prepared = deps.actions.listByStatus(run.id, "prepared");
    const pending = [...executing, ...prepared];
    if (pending.length === 0) {
      // A human gate is not an interruption. Preserve plan review, action
      // approval and user questions across restarts.
      if (
        run.status === "awaiting-plan-approval" ||
        run.status === "awaiting-action-approval" ||
        run.status === "awaiting-user-input"
      ) {
        continue;
      }
      if (run.status !== "interrupted") {
        deps.runs.updateStatus(run.id, "ready", now);
        summary.reopenedRuns.push(run.id);
        continue;
      }
    }
    deps.runs.updateStatus(run.id, "interrupted", now);
    summary.interruptedRuns.push(run.id);
    deps.events.append(
      run.id,
      "run.interrupted",
      {
        detectedAt: now,
        runningInvocationIds: deps.invocations.listRunning().filter((inv) => inv.runId === run.id).map((inv) => inv.id),
      },
      now,
    );

    for (const action of pending) {
      const outcome = deps.localReconciler?.classify(action.toolId, JSON.stringify(action.args)) ?? "conflict";
      deps.actions.updateStatus(action.actionId, "uncertain", now);
      const invocation = deps.invocations.findByIdempotencyKey(action.idempotencyKey);
      if (invocation !== null && invocation.status === "running") {
        deps.invocations.finish({
          id: invocation.id,
          status: "uncertain",
          resultDigest: null,
          outputBytes: 0,
          errorCode: "tool/reconciliation-needed",
          detail: "process interrupted mid-invocation; outcome unknown",
          at: now,
        });
      }
      summary.uncertainActions.push({ actionId: action.actionId, toolId: action.toolId, outcome });
      const kind = outcome === "conflict" ? "conflict-local" : outcome === "intended" ? "interrupted-tool" : "uncertain-remote";
      const detail =
        outcome === "conflict"
          ? "The target content matches neither the original nor the intended state. Manual review required."
          : outcome === "intended"
            ? "The target already contains the intended content; the write likely completed."
            : "The action was in flight when the app stopped; the outcome is unknown.";
      openCard(deps.cards, run, kind, detail, outcome === "intended" ? ["reconcile", "view-diff", "abandon"] : ["view-diff", "abandon", "ask-user"], now, action.actionId, action.toolId);
      deps.events.append(
        run.id,
        "run.recovery-card",
        { actionId: action.actionId, kind, detail, options: outcome === "intended" ? ["reconcile", "view-diff", "abandon"] : ["view-diff", "abandon", "ask-user"] },
        now,
      );
      if (outcome !== "conflict") {
        summary.conflictCards += 0;
      } else {
        summary.conflictCards += 1;
      }
    }
  }

  const expired = sweepExpiredApprovals(deps.approvals, now);
  summary.expiredApprovals = expired.length;
  return summary;
}

function openCard(
  cards: RecoveryCardRepository,
  run: RunRecord,
  kind: string,
  detail: string,
  options: readonly string[],
  at: IsoTimestamp,
  actionId = "none",
  toolId = "n/a",
): void {
  cards.open({
    runId: run.id,
    runTitle: run.title,
    actionId,
    kind,
    detail,
    toolId,
    targetSummary: run.title,
    options,
    at,
  });
}

function sweepExpiredApprovals(store: SqliteApprovalStore, now: IsoTimestamp): readonly ApprovalRecord[] {
  const expired: ApprovalRecord[] = [];
  for (const record of store.listAll()) {
    if (record.decision === "pending" && isExpired(record.expiresAt, now)) {
      const updated: ApprovalRecord = { ...record, decision: "expired", decidedAt: record.decidedAt ?? now };
      store.put(updated);
      expired.push(updated);
    }
  }
  return expired;
}

export { transitionRun };
