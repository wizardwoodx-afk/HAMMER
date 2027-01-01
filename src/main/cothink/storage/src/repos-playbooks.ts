/**
 * Repositories for the playbook version lifecycle (migration v9): versions,
 * user reviews, and improvement candidates from failed runs.
 *
 * Rows are parsed through the contracts schemas on the way out, like every
 * other repository.
 */

import {
  PlaybookImprovementSchema,
  PlaybookReviewSchema,
  PlaybookVersionSchema,
  type PlaybookImprovement,
  type PlaybookReview,
  type PlaybookVersion,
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

export class PlaybookVersionRepository {
  constructor(private readonly db: SqliteDatabase) {}

  add(version: PlaybookVersion): void {
    this.db
      .prepare(
        `INSERT INTO playbook_versions (id, playbook_id, version, status, definition_json, manifest_hash,
           fixtures_json, reviewed_by, reviewed_at, requires_fresh_auth, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        version.id,
        version.playbookId,
        version.version,
        version.status,
        JSON.stringify(version.definition),
        version.manifestHash,
        JSON.stringify(version.fixtures),
        version.reviewedBy,
        version.reviewedAt,
        version.requiresFreshAuthorization ? 1 : 0,
        version.createdAt,
        version.updatedAt,
      );
  }

  get(id: string): PlaybookVersion | null {
    const row = this.db.prepare(`SELECT * FROM playbook_versions WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  /** All versions of a playbook, newest first; older versions stay identifiable. */
  forPlaybook(playbookId: string): readonly PlaybookVersion[] {
    const rows = this.db
      .prepare(`SELECT * FROM playbook_versions WHERE playbook_id = ? ORDER BY version DESC`)
      .all(playbookId) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  activeFor(playbookId: string): PlaybookVersion | null {
    const row = this.db
      .prepare(`SELECT * FROM playbook_versions WHERE playbook_id = ? AND status = 'active' ORDER BY version DESC LIMIT 1`)
      .get(playbookId) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  nextVersionNumber(playbookId: string): number {
    const row = this.db
      .prepare(`SELECT COALESCE(MAX(version), 0) AS n FROM playbook_versions WHERE playbook_id = ?`)
      .get(playbookId) as { n: number };
    return Number(row.n) + 1;
  }

  /** Status moves are the lifecycle's job; the repository just records them. */
  setStatus(id: string, status: PlaybookVersion["status"], at: string, reviewedBy: string | null = null): void {
    this.db
      .prepare(`UPDATE playbook_versions SET status = ?, reviewed_by = COALESCE(?, reviewed_by), reviewed_at = ?, updated_at = ? WHERE id = ?`)
      .run(status, reviewedBy, at, at, id);
  }

  addFixtures(id: string, fixtures: PlaybookVersion["fixtures"], at: string): void {
    this.db
      .prepare(`UPDATE playbook_versions SET fixtures_json = ?, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify(fixtures), at, id);
  }

  private fromRow(row: Record<string, unknown>): PlaybookVersion {
    return PlaybookVersionSchema.parse({
      id: rowString(row, "id"),
      playbookId: rowString(row, "playbook_id"),
      version: num(row.version),
      status: rowString(row, "status"),
      definition: json<unknown>(row.definition_json, {}),
      manifestHash: rowString(row, "manifest_hash"),
      fixtures: json<unknown>(row.fixtures_json, []),
      reviewedBy: rowNullableString(row, "reviewed_by"),
      reviewedAt: rowNullableString(row, "reviewed_at"),
      requiresFreshAuthorization: num(row.requires_fresh_auth) === 1,
      createdAt: rowString(row, "created_at"),
      updatedAt: rowString(row, "updated_at"),
    });
  }
}

export class PlaybookReviewRepository {
  constructor(private readonly db: SqliteDatabase) {}

  add(review: PlaybookReview): void {
    this.db
      .prepare(
        `INSERT INTO playbook_reviews (id, playbook_id, version_id, version, manifest_hash, decision, reviewer, note, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        review.id,
        review.playbookId,
        review.versionId,
        review.version,
        review.manifestHash,
        review.decision,
        review.reviewer,
        review.note,
        review.at,
      );
  }

  forVersion(versionId: string): readonly PlaybookReview[] {
    const rows = this.db
      .prepare(`SELECT * FROM playbook_reviews WHERE version_id = ? ORDER BY at DESC`)
      .all(versionId) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  hasDecision(versionId: string): boolean {
    const row = this.db.prepare(`SELECT 1 AS one FROM playbook_reviews WHERE version_id = ? LIMIT 1`).get(versionId) as
      | { one: number }
      | undefined;
    return row !== undefined;
  }

  private fromRow(row: Record<string, unknown>): PlaybookReview {
    return PlaybookReviewSchema.parse({
      id: rowString(row, "id"),
      playbookId: rowString(row, "playbook_id"),
      versionId: rowString(row, "version_id"),
      version: num(row.version),
      manifestHash: rowString(row, "manifest_hash"),
      decision: rowString(row, "decision"),
      reviewer: rowString(row, "reviewer"),
      note: rowString(row, "note"),
      at: rowString(row, "at"),
    });
  }
}

export class PlaybookImprovementRepository {
  constructor(private readonly db: SqliteDatabase) {}

  add(improvement: PlaybookImprovement): void {
    this.db
      .prepare(
        `INSERT INTO playbook_improvements (id, playbook_id, based_on_version_id, run_id, failure_summary, proposed_change, status, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        improvement.id,
        improvement.playbookId,
        improvement.basedOnVersionId,
        improvement.runId,
        improvement.failureSummary,
        improvement.proposedChange,
        improvement.status,
        improvement.createdAt,
        improvement.decidedAt,
      );
  }

  get(id: string): PlaybookImprovement | null {
    const row = this.db.prepare(`SELECT * FROM playbook_improvements WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  forPlaybook(playbookId: string, limit = 100): readonly PlaybookImprovement[] {
    const rows = this.db
      .prepare(`SELECT * FROM playbook_improvements WHERE playbook_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(playbookId, limit) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  open(limit = 50): readonly PlaybookImprovement[] {
    const rows = this.db
      .prepare(`SELECT * FROM playbook_improvements WHERE status = 'open' ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  setStatus(id: string, status: PlaybookImprovement["status"], at: string): void {
    this.db.prepare(`UPDATE playbook_improvements SET status = ?, decided_at = ? WHERE id = ?`).run(status, at, id);
  }

  private fromRow(row: Record<string, unknown>): PlaybookImprovement {
    return PlaybookImprovementSchema.parse({
      id: rowString(row, "id"),
      playbookId: rowString(row, "playbook_id"),
      basedOnVersionId: rowString(row, "based_on_version_id"),
      runId: rowNullableString(row, "run_id"),
      failureSummary: rowString(row, "failure_summary"),
      proposedChange: rowString(row, "proposed_change"),
      status: rowString(row, "status"),
      createdAt: rowString(row, "created_at"),
      decidedAt: rowNullableString(row, "decided_at"),
    });
  }
}
