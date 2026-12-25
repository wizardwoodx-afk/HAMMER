/**
 * Policy-backed repositories: approvals (implements the policy ApprovalStore)
 * and workspace grants (implements the policy GrantStore).
 */

import {
  nowIso,
  parseIsoTimestamp,
  type ApprovalRecord,
  type WorkspaceGrant,
  type GrantOperation,
  type IsoTimestamp,
} from "@co-think/contracts";
import { rowString, rowNullableString, rowInt, rowBool, isRow, type SqliteDatabase } from "./db.js";
import type { ApprovalStore } from "@co-think/policy";
import type { GrantStore, AddGrantInput } from "@co-think/policy";
import { newGrantId } from "@co-think/contracts";

export class SqliteApprovalStore implements ApprovalStore {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  put(record: ApprovalRecord): void {
    this.db
      .prepare(
        `INSERT INTO approvals
         (id, run_id, action_id, action_digest, verb, target_summary, content_preview, diff_preview, risk, reversible,
          decision, policy_version, created_at, expires_at, decided_at, consumed_at, remember_scope, feedback)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           decision = excluded.decision,
           decided_at = excluded.decided_at,
           consumed_at = excluded.consumed_at,
           remember_scope = excluded.remember_scope,
           feedback = excluded.feedback`,
      )
      .run(
        record.id,
        record.runId,
        record.actionId,
        record.actionDigest,
        record.verb,
        record.targetSummary,
        record.contentPreview,
        record.diffPreview,
        record.risk,
        record.reversible ? 1 : 0,
        record.decision,
        record.policyVersion,
        record.createdAt,
        record.expiresAt,
        record.decidedAt,
        record.consumedAt,
        record.rememberScope,
        record.feedback,
      );
  }

  get(approvalId: string): ApprovalRecord | null {
    const row = this.db.prepare(`SELECT * FROM approvals WHERE id = ?`).get(approvalId) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.rowToRecord(row);
  }

  getByAction(actionId: string): ApprovalRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM approvals WHERE action_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(actionId) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.rowToRecord(row);
  }

  listPending(now: IsoTimestamp): readonly ApprovalRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM approvals WHERE decision = 'pending' AND expires_at > ? ORDER BY created_at ASC`)
      .all(now) as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  listForRun(runId: string): readonly ApprovalRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM approvals WHERE run_id = ? ORDER BY created_at ASC`)
      .all(runId) as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  listAll(): readonly ApprovalRecord[] {
    const rows = this.db.prepare(`SELECT * FROM approvals ORDER BY created_at ASC`).all() as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  private rowToRecord(row: Record<string, unknown>): ApprovalRecord {
    return {
      id: rowString(row, "id"),
      runId: rowString(row, "run_id"),
      actionId: rowString(row, "action_id"),
      actionDigest: rowString(row, "action_digest"),
      verb: rowString(row, "verb"),
      targetSummary: rowString(row, "target_summary"),
      contentPreview: rowNullableString(row, "content_preview"),
      diffPreview: rowNullableString(row, "diff_preview"),
      risk: rowString(row, "risk") as ApprovalRecord["risk"],
      reversible: rowBool(row, "reversible"),
      decision: rowString(row, "decision") as ApprovalRecord["decision"],
      policyVersion: rowInt(row, "policy_version"),
      createdAt: rowString(row, "created_at"),
      expiresAt: rowString(row, "expires_at"),
      decidedAt: rowNullableString(row, "decided_at"),
      consumedAt: rowNullableString(row, "consumed_at"),
      rememberScope: rowString(row, "remember_scope") as ApprovalRecord["rememberScope"],
      feedback: rowNullableString(row, "feedback"),
    };
  }
}

export class SqliteGrantStore implements GrantStore {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  list(): readonly WorkspaceGrant[] {
    const rows = this.db
      .prepare(`SELECT * FROM workspace_grants ORDER BY created_at ASC`)
      .all() as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  active(): readonly WorkspaceGrant[] {
    const rows = this.db
      .prepare(`SELECT * FROM workspace_grants WHERE revoked_at IS NULL ORDER BY created_at ASC`)
      .all() as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  get(grantId: string): WorkspaceGrant | null {
    const row = this.db.prepare(`SELECT * FROM workspace_grants WHERE id = ?`).get(grantId) as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? null : this.rowToRecord(row);
  }

  add(input: AddGrantInput): WorkspaceGrant {
    const ops: readonly GrantOperation[] = input.operations ?? ["read", "list", "search", "create", "edit", "move"];
    const id = newGrantId();
    const createdAt = nowIso();
    const label = input.label ?? input.path.split("/").filter(Boolean).pop() ?? input.path.slice(0, 60);
    try {
      this.db
        .prepare(
          `INSERT INTO workspace_grants (id, canonical_root, label, operations_json, created_at, revoked_at, source, note)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(id, input.path, label, JSON.stringify(ops), createdAt, input.source ?? "user-picker", input.note ?? null);
    } catch (error) {
      const message = (error as Error).message;
      if (message.includes("UNIQUE")) {
        throw new Error(`grant already exists for root (constraint)`);
      }
      throw error;
    }
    return {
      id,
      canonicalRoot: input.path,
      label,
      operations: [...ops],
      createdAt,
      revokedAt: null,
      source: input.source ?? "user-picker",
      note: input.note ?? null,
    };
  }

  revoke(grantId: string, revokedAt: IsoTimestamp): WorkspaceGrant {
    this.db
      .prepare(`UPDATE workspace_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`)
      .run(revokedAt, grantId);
    const updated = this.get(grantId);
    if (updated === null) {
      throw new Error(`unknown grant ${grantId.slice(0, 8)}`);
    }
    return updated;
  }

  findByRoot(canonicalRoot: string): WorkspaceGrant | null {
    const row = this.db
      .prepare(`SELECT * FROM workspace_grants WHERE canonical_root = ? ORDER BY created_at DESC LIMIT 1`)
      .get(canonicalRoot) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.rowToRecord(row);
  }

  private rowToRecord(row: Record<string, unknown>): WorkspaceGrant {
    return {
      id: rowString(row, "id"),
      canonicalRoot: rowString(row, "canonical_root"),
      label: rowString(row, "label"),
      operations: JSON.parse(rowString(row, "operations_json")) as GrantOperation[],
      createdAt: rowString(row, "created_at"),
      revokedAt: rowNullableString(row, "revoked_at"),
      source: rowString(row, "source") as WorkspaceGrant["source"],
      note: rowNullableString(row, "note"),
    };
  }
}
