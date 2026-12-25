/**
 * Repositories for the personal-workspace domain.
 *
 * Everything is parsed through the contracts schemas on the way out. Rows are
 * never handed to callers as loose objects: storage and the product cannot
 * drift apart on shape.
 */

import {
  CommitmentSchema,
  ContextClaimSchema,
  GoalSchema,
  OpportunitySchema,
  AttentionDecisionSchema,
  PlaybookSchema,
  RoutineSchema,
  BriefingSchema,
  ConnectorAccountSchema,
  HandoffCapsuleSchema,
  type Commitment,
  type ContextClaim,
  type Goal,
  type Opportunity,
  type AttentionDecision,
  type Playbook,
  type Routine,
  type Briefing,
  type ConnectorAccount,
  type HandoffCapsule,
} from "@co-think/contracts";
import { isRow, rowNullableString, rowString, type SqliteDatabase } from "./db.js";

function num(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function nullableNum(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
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

function requireRow(row: Record<string, unknown> | undefined, what: string): Record<string, unknown> {
  if (row === undefined || !isRow(row)) {
    throw new Error(`${what} row missing`);
  }
  return row;
}

/* ------------------------------------------------------------------ *
 * Goals
 * ------------------------------------------------------------------ */

export class GoalRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(goal: Goal): void {
    this.db
      .prepare(
        `INSERT INTO goals (id, title, description, status, priority, progress, deadline, tags_json, source, created_at, updated_at, last_touched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        goal.id,
        goal.title,
        goal.description,
        goal.status,
        goal.priority,
        goal.progress,
        goal.deadline,
        JSON.stringify(goal.tags),
        goal.source,
        goal.createdAt,
        goal.updatedAt,
        goal.lastTouchedAt,
      );
  }

  upsert(goal: Goal): void {
    this.db
      .prepare(
        `INSERT INTO goals (id, title, description, status, priority, progress, deadline, tags_json, source, created_at, updated_at, last_touched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title, description = excluded.description, status = excluded.status,
           priority = excluded.priority, progress = excluded.progress, deadline = excluded.deadline,
           tags_json = excluded.tags_json, updated_at = excluded.updated_at, last_touched_at = excluded.last_touched_at`,
      )
      .run(
        goal.id,
        goal.title,
        goal.description,
        goal.status,
        goal.priority,
        goal.progress,
        goal.deadline,
        JSON.stringify(goal.tags),
        goal.source,
        goal.createdAt,
        goal.updatedAt,
        goal.lastTouchedAt,
      );
  }

  get(id: string): Goal | null {
    const row = this.db.prepare(`SELECT * FROM goals WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  list(status?: Goal["status"]): readonly Goal[] {
    const rows = (
      status === undefined
        ? this.db.prepare(`SELECT * FROM goals ORDER BY status = 'active' DESC, priority DESC, updated_at DESC`).all()
        : this.db.prepare(`SELECT * FROM goals WHERE status = ? ORDER BY priority DESC, updated_at DESC`).all(status)
    ) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  update(goal: Goal): void {
    this.upsert(goal);
  }

  touch(id: string, at: string): void {
    this.db.prepare(`UPDATE goals SET last_touched_at = ?, updated_at = ? WHERE id = ?`).run(at, at, id);
  }

  countActive(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM goals WHERE status = 'active'`).get() as { n: number };
    return Number(row.n);
  }

  private fromRow(row: Record<string, unknown>): Goal {
    return GoalSchema.parse({
      id: rowString(row, "id"),
      title: rowString(row, "title"),
      description: rowString(row, "description"),
      status: rowString(row, "status"),
      priority: num(row.priority),
      progress: num(row.progress),
      deadline: rowNullableString(row, "deadline"),
      tags: json<unknown>(row.tags_json, []),
      source: rowString(row, "source"),
      createdAt: rowString(row, "created_at"),
      updatedAt: rowString(row, "updated_at"),
      lastTouchedAt: rowNullableString(row, "last_touched_at"),
    });
  }
}

/* ------------------------------------------------------------------ *
 * Opportunities
 * ------------------------------------------------------------------ */

export class OpportunityRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /** Insert unless an identical open suggestion already exists. */
  createIfNew(opportunity: Opportunity): boolean {
    const existing = this.db
      .prepare(`SELECT id FROM opportunities WHERE title = ? AND status IN ('new','snoozed') LIMIT 1`)
      .get(opportunity.title) as { id: string } | undefined;
    if (existing !== undefined) {
      return false;
    }
    this.db
      .prepare(
        `INSERT INTO opportunities (id, goal_id, title, summary, next_step, expected_benefit, missing_information_json,
           source_refs_json, source_event_ids_json, score, confidence, status, expires_at, created_at, decided_at,
           decision_reason, snoozed_until)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        opportunity.id,
        opportunity.goalId,
        opportunity.title,
        opportunity.summary,
        opportunity.nextStep,
        opportunity.expectedBenefit,
        JSON.stringify(opportunity.missingInformation),
        JSON.stringify(opportunity.sourceRefs),
        JSON.stringify(opportunity.sourceEventIds),
        opportunity.score,
        opportunity.confidence,
        opportunity.status,
        opportunity.expiresAt,
        opportunity.createdAt,
        opportunity.decidedAt,
        opportunity.decisionReason,
        opportunity.snoozedUntil,
      );
    return true;
  }

  get(id: string): Opportunity | null {
    const row = this.db.prepare(`SELECT * FROM opportunities WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  list(status?: Opportunity["status"]): readonly Opportunity[] {
    const rows = (
      status === undefined
        ? this.db.prepare(`SELECT * FROM opportunities ORDER BY status = 'new' DESC, score DESC, created_at DESC`).all()
        : this.db.prepare(`SELECT * FROM opportunities WHERE status = ? ORDER BY score DESC, created_at DESC`).all(status)
    ) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  decide(
    id: string,
    status: "accepted" | "dismissed" | "snoozed",
    at: string,
    reason: string | null,
    snoozedUntil: string | null,
  ): void {
    this.db
      .prepare(`UPDATE opportunities SET status = ?, decided_at = ?, decision_reason = ?, snoozed_until = ? WHERE id = ?`)
      .run(status, at, reason, snoozedUntil, id);
  }

  expireBefore(now: string): number {
    const result = this.db
      .prepare(`UPDATE opportunities SET status = 'expired', decided_at = ? WHERE status IN ('new','snoozed') AND expires_at <= ?`)
      .run(now, now);
    return Number(result.changes);
  }

  wakeSnoozed(now: string): number {
    const result = this.db
      .prepare(`UPDATE opportunities SET status = 'new', snoozed_until = NULL WHERE status = 'snoozed' AND snoozed_until <= ?`)
      .run(now);
    return Number(result.changes);
  }

  countNew(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM opportunities WHERE status = 'new'`).get() as { n: number };
    return Number(row.n);
  }

  private fromRow(row: Record<string, unknown>): Opportunity {
    return OpportunitySchema.parse({
      id: rowString(row, "id"),
      goalId: rowNullableString(row, "goal_id"),
      title: rowString(row, "title"),
      summary: rowString(row, "summary"),
      nextStep: rowString(row, "next_step"),
      expectedBenefit: rowString(row, "expected_benefit"),
      missingInformation: json<unknown>(row.missing_information_json, []),
      sourceRefs: json<unknown>(row.source_refs_json, []),
      sourceEventIds: json<unknown>(row.source_event_ids_json, []),
      score: num(row.score),
      confidence: num(row.confidence),
      status: rowString(row, "status"),
      expiresAt: rowString(row, "expires_at"),
      createdAt: rowString(row, "created_at"),
      decidedAt: rowNullableString(row, "decided_at"),
      decisionReason: rowNullableString(row, "decision_reason"),
      snoozedUntil: rowNullableString(row, "snoozed_until"),
    });
  }
}

/* ------------------------------------------------------------------ *
 * Attention
 * ------------------------------------------------------------------ */

export class AttentionRepository {
  constructor(private readonly db: SqliteDatabase) {}

  record(decision: AttentionDecision): void {
    this.db
      .prepare(
        `INSERT INTO attention_decisions (id, opportunity_id, decision, reason, score, budget_remaining, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        decision.id,
        decision.opportunityId,
        decision.decision,
        decision.reason,
        decision.score,
        decision.budgetRemaining,
        decision.decidedAt,
      );
  }

  listRecent(since: string): readonly AttentionDecision[] {
    const rows = this.db
      .prepare(`SELECT * FROM attention_decisions WHERE decided_at >= ? ORDER BY decided_at DESC`)
      .all(since) as Record<string, unknown>[];
    return rows.map((row) =>
      AttentionDecisionSchema.parse({
        id: rowString(row, "id"),
        opportunityId: rowString(row, "opportunity_id"),
        decision: rowString(row, "decision"),
        reason: rowString(row, "reason"),
        score: num(row.score),
        budgetRemaining: num(row.budget_remaining),
        decidedAt: rowString(row, "decided_at"),
      }),
    );
  }

  countSurfaced(since: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM attention_decisions WHERE decision = 'surface' AND decided_at >= ?`)
      .get(since) as { n: number };
    return Number(row.n);
  }

  addFeedback(
    goalId: string | null,
    kind: "dismissed" | "accepted" | "snoozed",
    weight: number,
    at: string,
    id: string,
    reason: string | null = null,
  ): void {
    this.db
      .prepare(`INSERT INTO attention_feedback (id, goal_id, kind, weight, created_at, reason) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, goalId, kind, weight, at, reason);
  }

  feedbackFor(goalId: string | null, since: string): readonly { kind: string; weight: number }[] {
    const rows = (
      goalId === null
        ? this.db.prepare(`SELECT kind, weight FROM attention_feedback WHERE created_at >= ?`).all(since)
        : this.db.prepare(`SELECT kind, weight FROM attention_feedback WHERE goal_id = ? AND created_at >= ?`).all(goalId, since)
    ) as { kind: string; weight: number }[];
    return rows.map((row) => ({ kind: row.kind, weight: num(row.weight) }));
  }

  countsByKind(since: string): Readonly<Record<string, number>> {
    const rows = this.db
      .prepare(`SELECT decision, COUNT(*) AS n FROM attention_decisions WHERE decided_at >= ? GROUP BY decision`)
      .all(since) as { decision: string; n: number }[];
    const result: Record<string, number> = {};
    for (const row of rows) {
      result[row.decision] = Number(row.n);
    }
    return result;
  }

  /** Feedback rows with their dismissal reason, for receptivity learning. */
  feedbackWithReasons(since: string): readonly { goalId: string | null; kind: string; reason: string | null; at: string }[] {
    const rows = this.db
      .prepare(`SELECT goal_id, kind, reason, created_at FROM attention_feedback WHERE created_at >= ? ORDER BY created_at`)
      .all(since) as Record<string, unknown>[];
    return rows.map((row) => ({
      goalId: rowNullableString(row, "goal_id"),
      kind: rowString(row, "kind"),
      reason: rowNullableString(row, "reason"),
      at: rowString(row, "created_at"),
    }));
  }

  /** The user can reset everything the system learned. */
  clearFeedback(): void {
    this.db.prepare(`DELETE FROM attention_feedback`).run();
  }
}

/* ------------------------------------------------------------------ *
 * Context claims
 * ------------------------------------------------------------------ */

export class ClaimRepository {
  constructor(private readonly db: SqliteDatabase) {}

  add(claim: ContextClaim): void {
    this.db
      .prepare(
        `INSERT INTO context_claims (id, statement, subject, source_json, confidence, trust, status, sensitivity, pinned, session_id, tags_json,
           created_at, updated_at, expires_at, last_used_at, supersedes_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        claim.id,
        claim.statement,
        claim.subject,
        JSON.stringify(claim.source),
        claim.confidence,
        claim.trust,
        claim.status,
        claim.sensitivity,
        claim.pinned ? 1 : 0,
        claim.sessionId,
        JSON.stringify(claim.tags),
        claim.createdAt,
        claim.updatedAt,
        claim.expiresAt,
        claim.lastUsedAt,
        claim.supersedesId,
      );
  }

  get(id: string): ContextClaim | null {
    const row = this.db.prepare(`SELECT * FROM context_claims WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  list(options: {
    status?: ContextClaim["status"];
    includeQuarantined?: boolean;
    limit?: number;
  } = {}): readonly ContextClaim[] {
    const limit = options.limit ?? 200;
    const rows = (
      options.status !== undefined
        ? this.db.prepare(`SELECT * FROM context_claims WHERE status = ? ORDER BY confidence DESC, updated_at DESC LIMIT ?`).all(options.status, limit)
        : options.includeQuarantined === true
          ? this.db.prepare(`SELECT * FROM context_claims ORDER BY status = 'active' DESC, confidence DESC LIMIT ?`).all(limit)
          : this.db.prepare(`SELECT * FROM context_claims WHERE status IN ('active','expired') ORDER BY status = 'active' DESC, confidence DESC LIMIT ?`).all(limit)
    ) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  search(text: string, includeQuarantined: boolean, limit: number): readonly ContextClaim[] {
    const like = `%${text.replace(/[%_]/gu, (match) => `\\${match}`)}%`;
    const rows = (
      includeQuarantined
        ? this.db
            .prepare(
              `SELECT * FROM context_claims WHERE (statement LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\')
               ORDER BY confidence DESC LIMIT ?`,
            )
            .all(like, like, like, limit)
        : this.db
            .prepare(
              `SELECT * FROM context_claims WHERE status = 'active' AND (statement LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\')
               ORDER BY confidence DESC LIMIT ?`,
            )
            .all(like, like, like, limit)
    ) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  setStatus(id: string, status: ContextClaim["status"], at: string): void {
    this.db.prepare(`UPDATE context_claims SET status = ?, updated_at = ? WHERE id = ?`).run(status, at, id);
  }

  touch(id: string, at: string): void {
    this.db.prepare(`UPDATE context_claims SET last_used_at = ? WHERE id = ?`).run(at, id);
  }

  expireBefore(now: string): number {
    const result = this.db
      .prepare(`UPDATE context_claims SET status = 'expired', updated_at = ? WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?`)
      .run(now, now);
    return Number(result.changes);
  }

  countActive(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM context_claims WHERE status = 'active'`).get() as { n: number };
    return Number(row.n);
  }

  /** Every claim whose provenance cites this source id, whatever its status. */
  listBySource(sourceId: string, limit = 1000): readonly ContextClaim[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM context_claims WHERE json_extract(source_json, '$.id') = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(sourceId, limit) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  setPinned(id: string, pinned: boolean, at: string): void {
    this.db.prepare(`UPDATE context_claims SET pinned = ?, updated_at = ? WHERE id = ?`).run(pinned ? 1 : 0, at, id);
  }

  /** A user correction: the statement changes, provenance records the human. */
  updateStatement(id: string, statement: string, at: string): void {
    this.db.prepare(`UPDATE context_claims SET statement = ?, updated_at = ? WHERE id = ?`).run(statement, at, id);
  }

  /** Review promotion: trust class and confidence move together. */
  updateTrust(id: string, trust: ContextClaim["trust"], confidence: number, at: string): void {
    this.db
      .prepare(`UPDATE context_claims SET trust = ?, confidence = ?, updated_at = ? WHERE id = ?`)
      .run(trust, confidence, at, id);
  }

  /** Session-scope claims never persist: one call removes a whole session. */
  deleteSession(sessionId: string): number {
    const result = this.db.prepare(`DELETE FROM context_claims WHERE session_id = ?`).run(sessionId);
    return Number(result.changes);
  }

  countAll(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM context_claims`).get() as { n: number };
    return Number(row.n);
  }

  private fromRow(row: Record<string, unknown>): ContextClaim {
    return ContextClaimSchema.parse({
      id: rowString(row, "id"),
      statement: rowString(row, "statement"),
      subject: rowString(row, "subject"),
      source: json<unknown>(row.source_json, {}),
      confidence: num(row.confidence),
      trust: rowString(row, "trust"),
      status: rowString(row, "status"),
      sensitivity: rowString(row, "sensitivity") || "normal",
      pinned: num(row.pinned) === 1,
      sessionId: rowNullableString(row, "session_id"),
      tags: json<unknown>(row.tags_json, []),
      createdAt: rowString(row, "created_at"),
      updatedAt: rowString(row, "updated_at"),
      expiresAt: rowNullableString(row, "expires_at"),
      lastUsedAt: rowNullableString(row, "last_used_at"),
      supersedesId: rowNullableString(row, "supersedes_id"),
    });
  }
}

/* ------------------------------------------------------------------ *
 * Commitments
 * ------------------------------------------------------------------ */

export class CommitmentRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(commitment: Commitment): void {
    this.db
      .prepare(
        `INSERT INTO commitments (id, title, detail, status, due_at, remind_at, source, goal_id, run_id,
           statement, confirmed, revision, created_at, updated_at, completed_at, outcome_note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        commitment.id,
        commitment.title,
        commitment.detail,
        commitment.status,
        commitment.dueAt,
        commitment.remindAt,
        commitment.source,
        commitment.goalId,
        commitment.runId,
        commitment.statement,
        commitment.confirmed ? 1 : 0,
        commitment.revision,
        commitment.createdAt,
        commitment.updatedAt,
        commitment.completedAt,
        commitment.outcomeNote,
      );
  }

  get(id: string): Commitment | null {
    const row = this.db.prepare(`SELECT * FROM commitments WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  list(status?: Commitment["status"]): readonly Commitment[] {
    const rows = (
      status === undefined
        ? this.db.prepare(`SELECT * FROM commitments ORDER BY status = 'open' DESC, due_at ASC`).all()
        : this.db.prepare(`SELECT * FROM commitments WHERE status = ? ORDER BY due_at ASC`).all(status)
    ) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  setStatus(id: string, status: Commitment["status"], at: string, note: string | null): void {
    this.db
      .prepare(`UPDATE commitments SET status = ?, updated_at = ?, completed_at = ?, outcome_note = ? WHERE id = ?`)
      .run(status, at, status === "done" ? at : null, note, id);
  }

  markMissed(now: string): number {
    const result = this.db
      .prepare(`UPDATE commitments SET status = 'missed', updated_at = ? WHERE status = 'open' AND due_at < ?`)
      .run(now, now);
    return Number(result.changes);
  }

  dueBetween(from: string, to: string): readonly Commitment[] {
    const rows = this.db
      .prepare(`SELECT * FROM commitments WHERE status = 'open' AND due_at >= ? AND due_at <= ? ORDER BY due_at ASC`)
      .all(from, to) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  countOpen(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM commitments WHERE status = 'open'`).get() as { n: number };
    return Number(row.n);
  }

  /** Apply user-accepted field changes; the revision row is the service's job. */
  updateFields(id: string, fields: { title?: string; detail?: string; dueAt?: string }, at: string): void {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (fields.title !== undefined) {
      sets.push("title = ?");
      values.push(fields.title);
    }
    if (fields.detail !== undefined) {
      sets.push("detail = ?");
      values.push(fields.detail);
    }
    if (fields.dueAt !== undefined) {
      sets.push("due_at = ?");
      values.push(fields.dueAt);
    }
    sets.push("updated_at = ?", "revision = revision + 1");
    values.push(at, id);
    this.db.prepare(`UPDATE commitments SET ${sets.join(", ")} WHERE id = ?`).run(...values);
  }

  setConfirmed(id: string, confirmed: boolean, at: string): void {
    this.db.prepare(`UPDATE commitments SET confirmed = ?, updated_at = ? WHERE id = ?`).run(confirmed ? 1 : 0, at, id);
  }

  private fromRow(row: Record<string, unknown>): Commitment {
    return CommitmentSchema.parse({
      id: rowString(row, "id"),
      title: rowString(row, "title"),
      detail: rowString(row, "detail"),
      status: rowString(row, "status"),
      dueAt: rowString(row, "due_at"),
      remindAt: rowNullableString(row, "remind_at"),
      source: rowString(row, "source"),
      goalId: rowNullableString(row, "goal_id"),
      runId: rowNullableString(row, "run_id"),
      statement: rowString(row, "statement"),
      confirmed: num(row.confirmed) === 1,
      revision: num(row.revision),
      createdAt: rowString(row, "created_at"),
      updatedAt: rowString(row, "updated_at"),
      completedAt: rowNullableString(row, "completed_at"),
      outcomeNote: rowNullableString(row, "outcome_note"),
    });
  }
}

/* ------------------------------------------------------------------ *
 * Playbooks and routines
 * ------------------------------------------------------------------ */

export class PlaybookRepository {
  constructor(private readonly db: SqliteDatabase) {}

  upsert(playbook: Playbook): void {
    this.db
      .prepare(
        `INSERT INTO playbooks (id, name, description, version, category, inputs_json, steps_json,
           completion_criteria_json, built_in, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name, description = excluded.description, version = excluded.version,
           category = excluded.category, inputs_json = excluded.inputs_json, steps_json = excluded.steps_json,
           completion_criteria_json = excluded.completion_criteria_json, updated_at = excluded.updated_at`,
      )
      .run(
        playbook.id,
        playbook.name,
        playbook.description,
        playbook.version,
        playbook.category,
        JSON.stringify(playbook.inputs),
        JSON.stringify(playbook.steps),
        JSON.stringify(playbook.completionCriteria),
        playbook.builtIn ? 1 : 0,
        playbook.createdAt,
        playbook.updatedAt,
      );
  }

  get(id: string): Playbook | null {
    const row = this.db.prepare(`SELECT * FROM playbooks WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  list(): readonly Playbook[] {
    const rows = this.db.prepare(`SELECT * FROM playbooks ORDER BY built_in DESC, name ASC`).all() as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  private fromRow(row: Record<string, unknown>): Playbook {
    return PlaybookSchema.parse({
      id: rowString(row, "id"),
      name: rowString(row, "name"),
      description: rowString(row, "description"),
      version: num(row.version),
      category: rowString(row, "category"),
      inputs: json<unknown>(row.inputs_json, []),
      steps: json<unknown>(row.steps_json, []),
      completionCriteria: json<unknown>(row.completion_criteria_json, []),
      builtIn: num(row.built_in) === 1,
      createdAt: rowString(row, "created_at"),
      updatedAt: rowString(row, "updated_at"),
    });
  }
}

export class RoutineRepository {
  constructor(private readonly db: SqliteDatabase) {}

  upsert(routine: Routine): void {
    this.db
      .prepare(
        `INSERT INTO routines (id, playbook_id, name, cron, timezone, enabled, goal_template, last_run_at,
           next_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           playbook_id = excluded.playbook_id, name = excluded.name, cron = excluded.cron,
           timezone = excluded.timezone, enabled = excluded.enabled, goal_template = excluded.goal_template,
           last_run_at = excluded.last_run_at, next_run_at = excluded.next_run_at, updated_at = excluded.updated_at`,
      )
      .run(
        routine.id,
        routine.playbookId,
        routine.name,
        routine.cron,
        routine.timezone,
        routine.enabled ? 1 : 0,
        routine.goalTemplate,
        routine.lastRunAt,
        routine.nextRunAt,
        routine.createdAt,
        routine.updatedAt,
      );
  }

  get(id: string): Routine | null {
    const row = this.db.prepare(`SELECT * FROM routines WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  list(): readonly Routine[] {
    const rows = this.db.prepare(`SELECT * FROM routines ORDER BY enabled DESC, name ASC`).all() as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  setEnabled(id: string, enabled: boolean, at: string): void {
    this.db.prepare(`UPDATE routines SET enabled = ?, updated_at = ? WHERE id = ?`).run(enabled ? 1 : 0, at, id);
  }

  markRun(id: string, lastRunAt: string, nextRunAt: string | null, at: string): void {
    this.db
      .prepare(`UPDATE routines SET last_run_at = ?, next_run_at = ?, updated_at = ? WHERE id = ?`)
      .run(lastRunAt, nextRunAt, at, id);
  }

  due(now: string): readonly Routine[] {
    const rows = this.db
      .prepare(`SELECT * FROM routines WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC`)
      .all(now) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  private fromRow(row: Record<string, unknown>): Routine {
    return RoutineSchema.parse({
      id: rowString(row, "id"),
      playbookId: rowString(row, "playbook_id"),
      name: rowString(row, "name"),
      cron: rowString(row, "cron"),
      timezone: rowString(row, "timezone"),
      enabled: num(row.enabled) === 1,
      goalTemplate: rowString(row, "goal_template"),
      lastRunAt: rowNullableString(row, "last_run_at"),
      nextRunAt: rowNullableString(row, "next_run_at"),
      createdAt: rowString(row, "created_at"),
      updatedAt: rowString(row, "updated_at"),
    });
  }
}

/* ------------------------------------------------------------------ *
 * Briefings
 * ------------------------------------------------------------------ */

export class BriefingRepository {
  constructor(private readonly db: SqliteDatabase) {}

  save(briefing: Briefing): void {
    this.db
      .prepare(
        `INSERT INTO briefings (id, kind, headline, generated_at, window_start, window_end, sections_json, source_refs_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        briefing.id,
        briefing.kind,
        briefing.headline,
        briefing.generatedAt,
        briefing.windowStart,
        briefing.windowEnd,
        JSON.stringify(briefing.sections),
        JSON.stringify(briefing.sourceRefs),
      );
  }

  latest(): Briefing | null {
    const row = this.db.prepare(`SELECT * FROM briefings ORDER BY generated_at DESC LIMIT 1`).get() as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  list(limit = 30): readonly Briefing[] {
    const rows = this.db.prepare(`SELECT * FROM briefings ORDER BY generated_at DESC LIMIT ?`).all(limit) as Record<
      string,
      unknown
    >[];
    return rows.map((row) => this.fromRow(row));
  }

  private fromRow(row: Record<string, unknown>): Briefing {
    return BriefingSchema.parse({
      id: rowString(row, "id"),
      kind: rowString(row, "kind"),
      headline: rowString(row, "headline"),
      generatedAt: rowString(row, "generated_at"),
      windowStart: rowString(row, "window_start"),
      windowEnd: rowString(row, "window_end"),
      sections: json<unknown>(row.sections_json, []),
      sourceRefs: json<unknown>(row.source_refs_json, []),
    });
  }
}

/* ------------------------------------------------------------------ *
 * Connector accounts
 * ------------------------------------------------------------------ */

export class ConnectorRepository {
  constructor(private readonly db: SqliteDatabase) {}

  upsert(account: ConnectorAccount): void {
    this.db
      .prepare(
        `INSERT INTO connector_accounts (id, connector_id, display_name, status, scopes_json, kind, last_sync_at,
           last_error, created_at, updated_at, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           connector_id = excluded.connector_id, display_name = excluded.display_name, status = excluded.status,
           scopes_json = excluded.scopes_json, kind = excluded.kind, last_sync_at = excluded.last_sync_at,
           last_error = excluded.last_error, updated_at = excluded.updated_at, metadata_json = excluded.metadata_json`,
      )
      .run(
        account.id,
        account.connectorId,
        account.displayName,
        account.status,
        JSON.stringify(account.scopes),
        account.kind,
        account.lastSyncAt,
        account.lastError,
        account.createdAt,
        account.updatedAt,
        JSON.stringify(account.metadata),
      );
  }

  get(id: string): ConnectorAccount | null {
    const row = this.db.prepare(`SELECT * FROM connector_accounts WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  list(): readonly ConnectorAccount[] {
    const rows = this.db.prepare(`SELECT * FROM connector_accounts ORDER BY kind ASC, display_name ASC`).all() as Record<
      string,
      unknown
    >[];
    return rows.map((row) => this.fromRow(row));
  }

  setStatus(id: string, status: ConnectorAccount["status"], at: string, error: string | null): void {
    this.db
      .prepare(`UPDATE connector_accounts SET status = ?, last_error = ?, updated_at = ? WHERE id = ?`)
      .run(status, error, at, id);
  }

  markSync(id: string, at: string): void {
    this.db
      .prepare(`UPDATE connector_accounts SET last_sync_at = ?, updated_at = ?, last_error = NULL WHERE id = ?`)
      .run(at, at, id);
  }

  /** Grant revocation on disconnect: the scope list empties in place. */
  setScopes(id: string, scopes: readonly string[], at: string): void {
    this.db
      .prepare(`UPDATE connector_accounts SET scopes_json = ?, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify(scopes), at, id);
  }

  private fromRow(row: Record<string, unknown>): ConnectorAccount {
    return ConnectorAccountSchema.parse({
      id: rowString(row, "id"),
      connectorId: rowString(row, "connector_id"),
      displayName: rowString(row, "display_name"),
      status: rowString(row, "status"),
      scopes: json<unknown>(row.scopes_json, []),
      kind: rowString(row, "kind"),
      lastSyncAt: rowNullableString(row, "last_sync_at"),
      lastError: rowNullableString(row, "last_error"),
      createdAt: rowString(row, "created_at"),
      updatedAt: rowString(row, "updated_at"),
      metadata: json<unknown>(row.metadata_json, {}),
    });
  }
}

/* ------------------------------------------------------------------ *
 * Handoff capsules
 * ------------------------------------------------------------------ */

export class HandoffRepository {
  constructor(private readonly db: SqliteDatabase) {}

  save(capsule: HandoffCapsule): void {
    this.db
      .prepare(
        `INSERT INTO handoff_capsules (id, created_at, source_app, run_id, title, summary, surface,
           selfimpulse_mode, positions_json, artifact_ids_json, open_questions_json, goal_id, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        capsule.id,
        capsule.createdAt,
        capsule.sourceApp,
        capsule.runId,
        capsule.title,
        capsule.summary,
        capsule.surface,
        capsule.selfimpulseMode,
        JSON.stringify(capsule.positions),
        JSON.stringify(capsule.artifactIds),
        JSON.stringify(capsule.openQuestions),
        capsule.goalId,
        capsule.expiresAt,
      );
  }

  latest(): HandoffCapsule | null {
    const row = this.db.prepare(`SELECT * FROM handoff_capsules ORDER BY created_at DESC LIMIT 1`).get() as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? null : this.fromRow(row);
  }

  list(limit = 30): readonly HandoffCapsule[] {
    const rows = this.db
      .prepare(`SELECT * FROM handoff_capsules WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  /** Unexpired, unarchived capsules — what SelfImpulse should still see. */
  pending(now: string, limit = 100): readonly HandoffCapsule[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM handoff_capsules WHERE archived_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(now, limit) as Record<string, unknown>[];
    return rows.map((row) => this.fromRow(row));
  }

  /** Mark a capsule archived; it stays in the database but leaves the inbox. */
  archive(id: string, at: string): boolean {
    const result = this.db
      .prepare(`UPDATE handoff_capsules SET archived_at = ? WHERE id = ? AND archived_at IS NULL`)
      .run(at, id);
    return Number(result.changes) === 1;
  }

  /** Delete expired capsules from the ledger; the service removes their files. */
  purgeExpired(now: string): readonly string[] {
    const rows = this.db
      .prepare(`SELECT id FROM handoff_capsules WHERE expires_at IS NOT NULL AND expires_at <= ?`)
      .all(now) as Record<string, unknown>[];
    this.db.prepare(`DELETE FROM handoff_capsules WHERE expires_at IS NOT NULL AND expires_at <= ?`).run(now);
    return rows.map((row) => String(row.id));
  }

  private fromRow(row: Record<string, unknown>): HandoffCapsule {
    return HandoffCapsuleSchema.parse({
      id: rowString(row, "id"),
      createdAt: rowString(row, "created_at"),
      sourceApp: rowString(row, "source_app"),
      runId: rowNullableString(row, "run_id"),
      title: rowString(row, "title"),
      summary: rowString(row, "summary"),
      surface: rowString(row, "surface"),
      selfimpulseMode: rowString(row, "selfimpulse_mode"),
      positions: json<unknown>(row.positions_json, []),
      artifactIds: json<unknown>(row.artifact_ids_json, []),
      openQuestions: json<unknown>(row.open_questions_json, []),
      goalId: rowNullableString(row, "goal_id"),
      expiresAt: rowNullableString(row, "expires_at"),
    });
  }
}
