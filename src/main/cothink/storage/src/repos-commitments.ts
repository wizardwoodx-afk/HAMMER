/**
 * Repositories for the commitment-drift layer added in migration v7:
 * evidence, watched dependencies, accepted revisions, and drift signals.
 *
 * The drift sentinel reads these; nothing but a user-accepted proposal may
 * change the commitment itself. Rows are parsed through the contracts
 * schemas on the way out, like every other repository.
 */

import {
  CommitmentDependencySchema,
  CommitmentEvidenceSchema,
  CommitmentRevisionSchema,
  DriftSignalSchema,
  type CommitmentDependency,
  type CommitmentEvidence,
  type CommitmentRevision,
  type DriftSignal,
} from "@co-think/contracts";
import { rowNullableString, rowString, type SqliteDatabase } from "./db.js";

function num(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function json<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || value.length === 0) {
    return fallback;
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/* ------------------------------------------------------------------ *
 * Evidence
 * ------------------------------------------------------------------ */

export class CommitmentEvidenceRepository {
  constructor(private readonly db: SqliteDatabase) {}

  add(evidence: CommitmentEvidence): void {
    this.db
      .prepare(
        `INSERT INTO commitment_evidence (id, commitment_id, kind, ref, label, scope, observed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        evidence.id,
        evidence.commitmentId,
        evidence.kind,
        evidence.ref,
        evidence.label,
        evidence.scope,
        evidence.observedAt,
      );
  }

  forCommitment(commitmentId: string): readonly CommitmentEvidence[] {
    const rows = this.db
      .prepare(`SELECT * FROM commitment_evidence WHERE commitment_id = ? ORDER BY observed_at DESC`)
      .all(commitmentId) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  private fromRow(row: Record<string, unknown>): CommitmentEvidence {
    return CommitmentEvidenceSchema.parse({
      id: rowString(row, "id"),
      commitmentId: rowString(row, "commitment_id"),
      kind: rowString(row, "kind"),
      ref: rowString(row, "ref"),
      label: rowString(row, "label"),
      scope: rowNullableString(row, "scope"),
      observedAt: rowString(row, "observed_at"),
    });
  }
}

/* ------------------------------------------------------------------ *
 * Dependencies
 * ------------------------------------------------------------------ */

export class CommitmentDependencyRepository {
  constructor(private readonly db: SqliteDatabase) {}

  add(dependency: CommitmentDependency): void {
    this.db
      .prepare(
        `INSERT INTO commitment_dependencies (id, commitment_id, kind, description, status, scope, resolved_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        dependency.id,
        dependency.commitmentId,
        dependency.kind,
        dependency.description,
        dependency.status,
        dependency.scope,
        dependency.resolvedAt,
        dependency.createdAt,
        dependency.updatedAt,
      );
  }

  get(id: string): CommitmentDependency | null {
    const row = this.db.prepare(`SELECT * FROM commitment_dependencies WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  forCommitment(commitmentId: string): readonly CommitmentDependency[] {
    const rows = this.db
      .prepare(`SELECT * FROM commitment_dependencies WHERE commitment_id = ? ORDER BY created_at`)
      .all(commitmentId) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  setStatus(id: string, status: CommitmentDependency["status"], at: string): void {
    this.db
      .prepare(
        `UPDATE commitment_dependencies SET status = ?, resolved_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(status, status === "resolved" ? at : null, at, id);
  }

  removeForCommitment(commitmentId: string): void {
    this.db.prepare(`DELETE FROM commitment_dependencies WHERE commitment_id = ?`).run(commitmentId);
  }

  private fromRow(row: Record<string, unknown>): CommitmentDependency {
    return CommitmentDependencySchema.parse({
      id: rowString(row, "id"),
      commitmentId: rowString(row, "commitment_id"),
      kind: rowString(row, "kind"),
      description: rowString(row, "description"),
      status: rowString(row, "status"),
      scope: rowNullableString(row, "scope"),
      resolvedAt: rowNullableString(row, "resolved_at"),
      createdAt: rowString(row, "created_at"),
      updatedAt: rowString(row, "updated_at"),
    });
  }
}

/* ------------------------------------------------------------------ *
 * Revisions
 * ------------------------------------------------------------------ */

export class CommitmentRevisionRepository {
  constructor(private readonly db: SqliteDatabase) {}

  add(revision: CommitmentRevision): void {
    this.db
      .prepare(
        `INSERT INTO commitment_revisions (id, commitment_id, field, from_value, to_value, reason, by, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        revision.id,
        revision.commitmentId,
        revision.field,
        revision.from,
        revision.to,
        revision.reason,
        revision.by,
        revision.at,
      );
  }

  forCommitment(commitmentId: string): readonly CommitmentRevision[] {
    const rows = this.db
      .prepare(`SELECT * FROM commitment_revisions WHERE commitment_id = ? ORDER BY at DESC`)
      .all(commitmentId) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  countDueMoves(commitmentId: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM commitment_revisions WHERE commitment_id = ? AND field = 'dueAt'`)
      .get(commitmentId) as { n: number };
    return Number(row.n);
  }

  private fromRow(row: Record<string, unknown>): CommitmentRevision {
    return CommitmentRevisionSchema.parse({
      id: rowString(row, "id"),
      commitmentId: rowString(row, "commitment_id"),
      field: rowString(row, "field"),
      from: rowString(row, "from_value"),
      to: rowString(row, "to_value"),
      reason: rowString(row, "reason"),
      by: rowString(row, "by"),
      at: rowString(row, "at"),
    });
  }
}

/* ------------------------------------------------------------------ *
 * Drift signals
 * ------------------------------------------------------------------ */

export class DriftSignalRepository {
  constructor(private readonly db: SqliteDatabase) {}

  add(signal: DriftSignal): void {
    this.db
      .prepare(
        `INSERT INTO drift_signals (id, commitment_id, kind, severity, detail, suggested_next_step, evidence_refs_json, detected_at, acknowledged_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        signal.id,
        signal.commitmentId,
        signal.kind,
        signal.severity,
        signal.detail,
        signal.suggestedNextStep,
        JSON.stringify(signal.evidenceRefs),
        signal.detectedAt,
        signal.acknowledgedAt,
      );
  }

  get(id: string): DriftSignal | null {
    const row = this.db.prepare(`SELECT * FROM drift_signals WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  /** Open (unacknowledged) signals for one commitment. */
  openFor(commitmentId: string): readonly DriftSignal[] {
    const rows = this.db
      .prepare(`SELECT * FROM drift_signals WHERE commitment_id = ? AND acknowledged_at IS NULL ORDER BY detected_at DESC`)
      .all(commitmentId) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  /** All open signals, newest first; the alert surface reads this. */
  open(limit = 100): readonly DriftSignal[] {
    const rows = this.db
      .prepare(`SELECT * FROM drift_signals WHERE acknowledged_at IS NULL ORDER BY detected_at DESC LIMIT ?`)
      .all(limit) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  forCommitment(commitmentId: string, limit = 100): readonly DriftSignal[] {
    const rows = this.db
      .prepare(`SELECT * FROM drift_signals WHERE commitment_id = ? ORDER BY detected_at DESC LIMIT ?`)
      .all(commitmentId, limit) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  acknowledge(id: string, at: string): void {
    this.db.prepare(`UPDATE drift_signals SET acknowledged_at = ? WHERE id = ?`).run(at, id);
  }

  /** Duplicate suppression: same commitment, same kind, still open. */
  hasOpen(commitmentId: string, kind: DriftSignal["kind"]): boolean {
    const row = this.db
      .prepare(`SELECT 1 AS one FROM drift_signals WHERE commitment_id = ? AND kind = ? AND acknowledged_at IS NULL LIMIT 1`)
      .get(commitmentId, kind) as { one: number } | undefined;
    return row !== undefined;
  }

  private fromRow(row: Record<string, unknown>): DriftSignal {
    return DriftSignalSchema.parse({
      id: rowString(row, "id"),
      commitmentId: rowString(row, "commitment_id"),
      kind: rowString(row, "kind"),
      severity: rowString(row, "severity"),
      detail: rowString(row, "detail"),
      suggestedNextStep: rowString(row, "suggested_next_step"),
      evidenceRefs: json<string[]>(row.evidence_refs_json, []),
      detectedAt: rowString(row, "detected_at"),
      acknowledgedAt: rowNullableString(row, "acknowledged_at"),
    });
  }
}
