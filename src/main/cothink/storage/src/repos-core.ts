/**
 * Core repositories: runs, plan versions, action intents.
 */

import {
  asActionId,
  asPlanVersionRowId,
  newPlanVersionRowId,
  nowIso,
  RunBudgetSchema,
  RunRecordSchema,
  ActionIntentRecordSchema,
  computeActionDigest,
  normalizedArgsJson,
  idempotencyKey,
  type RunRecord,
  type RunBudget,
  type RunStatus,
  type PlanDefinition,
  type PlanVersionRecord,
  type PlanRevisionMeta,
  type PlanDefinition as PlanDefinitionType,
  type ActionIntentRecord,
  type ActionStatus,
  type ResourceTarget,
  type IsoTimestamp,
  PLAN_SCHEMA_VERSION,
} from "@co-think/contracts";
import { StorageError, rowString, rowNullableString, rowInt, rowNullableInt, isRow, type SqliteDatabase } from "./db.js";

export class RunRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  create(record: RunRecord): void {
    this.db
      .prepare(
        `INSERT INTO runs (id, title, goal, status, created_at, updated_at, model_config_ref, contract_version, generation, budget_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.title,
        record.goal,
        record.status,
        record.createdAt,
        record.updatedAt,
        record.modelConfigRef,
        record.contractVersion,
        record.generation,
        JSON.stringify(record.budget),
      );
  }

  get(runId: string): RunRecord | null {
    const row = this.db
      .prepare(`SELECT id, title, goal, status, created_at, updated_at, model_config_ref, contract_version, generation, budget_json FROM runs WHERE id = ?`)
      .get(runId) as Record<string, unknown> | undefined;
    if (row === undefined) {
      return null;
    }
    const budget: RunBudget = RunBudgetSchema.parse(JSON.parse(rowString(row, "budget_json")));
    return RunRecordSchema.parse({
      id: rowString(row, "id"),
      title: rowString(row, "title"),
      goal: rowString(row, "goal"),
      status: rowString(row, "status"),
      createdAt: rowString(row, "created_at"),
      updatedAt: rowString(row, "updated_at"),
      modelConfigRef: rowNullableString(row, "model_config_ref"),
      contractVersion: rowInt(row, "contract_version"),
      generation: rowInt(row, "generation"),
      budget,
    });
  }

  updateStatus(runId: string, status: RunStatus, at: string, generationBump = false): void {
    const result = generationBump
      ? this.db
          .prepare(`UPDATE runs SET status = ?, updated_at = ?, generation = generation + 1 WHERE id = ?`)
          .run(status, at, runId)
      : this.db.prepare(`UPDATE runs SET status = ?, updated_at = ? WHERE id = ?`).run(status, at, runId);
    if (Number(result.changes) === 0) {
      throw new StorageError("storage/constraint-violation", `unknown run ${runId.slice(0, 8)}`);
    }
  }

  updateBudget(runId: string, budget: RunBudget, at: string): void {
    this.db
      .prepare(`UPDATE runs SET budget_json = ?, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify(budget), at, runId);
  }

  updateContractVersion(runId: string, version: number, at: string): void {
    this.db
      .prepare(`UPDATE runs SET contract_version = ?, updated_at = ? WHERE id = ?`)
      .run(version, at, runId);
  }

  setTitle(runId: string, title: string, at: string): void {
    this.db.prepare(`UPDATE runs SET title = ?, updated_at = ? WHERE id = ?`).run(title, at, runId);
  }

  setModelConfigRef(runId: string, ref: string | null, at: string): void {
    this.db.prepare(`UPDATE runs SET model_config_ref = ?, updated_at = ? WHERE id = ?`).run(ref, at, runId);
  }

  list(limit: number, activeOnly: boolean): readonly RunRecord[] {
    const statuses = ["created", "planning", "awaiting-plan-approval", "ready", "running", "awaiting-action-approval", "awaiting-user-input", "verifying", "cancelling", "interrupted", "reconciling"];
    const rows = activeOnly
      ? (this.db
          .prepare(
            `SELECT id, title, goal, status, created_at, updated_at, model_config_ref, contract_version, generation, budget_json
             FROM runs WHERE status IN (${statuses.map(() => "?").join(",")}) ORDER BY updated_at DESC LIMIT ?`,
          )
          .all(...statuses, limit) as Record<string, unknown>[])
      : (this.db
          .prepare(
            `SELECT id, title, goal, status, created_at, updated_at, model_config_ref, contract_version, generation, budget_json
             FROM runs ORDER BY updated_at DESC LIMIT ?`,
          )
          .all(limit) as Record<string, unknown>[]);
    return rows.map((row) => {
      const budget: RunBudget = RunBudgetSchema.parse(JSON.parse(rowString(row, "budget_json")));
      return RunRecordSchema.parse({
        id: rowString(row, "id"),
        title: rowString(row, "title"),
        goal: rowString(row, "goal"),
        status: rowString(row, "status"),
        createdAt: rowString(row, "created_at"),
        updatedAt: rowString(row, "updated_at"),
        modelConfigRef: rowNullableString(row, "model_config_ref"),
        contractVersion: rowInt(row, "contract_version"),
        generation: rowInt(row, "generation"),
        budget,
      });
    });
  }

  listNonterminal(): readonly RunRecord[] {
    return this.list(1000, true);
  }

  delete(runId: string): void {
    this.db.transactionImmediate(() => {
      this.db.prepare(`DELETE FROM run_projection WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM run_events WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM plan_versions WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM action_intents WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM approvals WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM artifacts WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM artifact_provenance WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM artifact_verifications WHERE artifact_id NOT IN (SELECT id FROM artifacts)`).run();
      this.db.prepare(`DELETE FROM tool_invocations WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM usage_records WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM recovery_cards WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM reconciliation_journal WHERE run_id = ?`).run(runId);
      this.db.prepare(`DELETE FROM runs WHERE id = ?`).run(runId);
    });
  }

  count(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM runs`).get() as { n: number };
    return Number(row.n);
  }
}

export class PlanVersionRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  insert(runId: string, revision: number, plan: PlanDefinitionType, meta: PlanRevisionMeta, at: string): PlanVersionRecord {
    const id = asPlanVersionRowId(newPlanVersionRowId());
    const record: PlanVersionRecord = {
      id,
      runId,
      revision,
      schemaVersion: PLAN_SCHEMA_VERSION,
      planJson: JSON.stringify(plan),
      meta,
    };
    const result = this.db
      .prepare(
        `INSERT INTO plan_versions (id, run_id, revision, schema_version, plan_json, created_by, change_summary, replaces_revision, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, runId, revision, PLAN_SCHEMA_VERSION, record.planJson, meta.createdBy, meta.changeSummary, meta.replacesRevision, meta.createdAt);
    void result;
    return record;
  }

  getLatest(runId: string): PlanVersionRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, run_id, revision, schema_version, plan_json, created_by, change_summary, replaces_revision, created_at
         FROM plan_versions WHERE run_id = ? ORDER BY revision DESC LIMIT 1`,
      )
      .get(runId) as Record<string, unknown> | undefined;
    if (row === undefined) {
      return null;
    }
    return this.rowToRecord(row);
  }

  getRevision(runId: string, revision: number): PlanVersionRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, run_id, revision, schema_version, plan_json, created_by, change_summary, replaces_revision, created_at
         FROM plan_versions WHERE run_id = ? AND revision = ?`,
      )
      .get(runId, revision) as Record<string, unknown> | undefined;
    if (row === undefined) {
      return null;
    }
    return this.rowToRecord(row);
  }

  listAll(runId: string): readonly PlanVersionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, run_id, revision, schema_version, plan_json, created_by, change_summary, replaces_revision, created_at
         FROM plan_versions WHERE run_id = ? ORDER BY revision ASC`,
      )
      .all(runId) as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  latestRevisionNumber(runId: string): number {
    const row = this.db
      .prepare(`SELECT MAX(revision) AS rev FROM plan_versions WHERE run_id = ?`)
      .get(runId) as { rev: number | null };
    return row.rev ?? -1;
  }

  private rowToRecord(row: Record<string, unknown>): PlanVersionRecord {
    return {
      id: rowString(row, "id"),
      runId: rowString(row, "run_id"),
      revision: rowInt(row, "revision"),
      schemaVersion: rowInt(row, "schema_version"),
      planJson: rowString(row, "plan_json"),
      meta: {
        revision: rowInt(row, "revision"),
        createdAt: rowString(row, "created_at"),
        createdBy: rowString(row, "created_by") as PlanRevisionMeta["createdBy"],
        replacesRevision: rowNullableInt(row, "replaces_revision"),
        changeSummary: rowString(row, "change_summary"),
      },
    };
  }
}

export class ActionIntentRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  insert(record: ActionIntentRecord, lockIds: readonly string[]): void {
    this.db
      .prepare(
        `INSERT INTO action_intents
         (action_id, run_id, step_id, tool_id, schema_version, args_json, targets_json, risk, rationale, digest, idempotency_key,
          status, approval_id, attempt, proposed_at, updated_at, expected_resource_version, lock_ids_json, fingerprint)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.actionId,
        record.runId,
        record.stepId,
        record.toolId,
        record.schemaVersion,
        JSON.stringify(record.args),
        JSON.stringify(record.targets),
        record.risk,
        record.rationale,
        record.digest,
        record.idempotencyKey,
        record.status,
        record.approvalId,
        record.attempt,
        record.proposedAt,
        record.updatedAt,
        null,
        JSON.stringify(lockIds),
        null,
      );
  }

  get(actionId: string): ActionIntentRecord | null {
    const row = this.byId(actionId);
    return row === undefined ? null : this.rowToRecord(row);
  }

  byIdempotencyKey(key: string): ActionIntentRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM action_intents WHERE idempotency_key = ?`)
      .get(key) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.rowToRecord(row);
  }

  listForRun(runId: string): readonly ActionIntentRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM action_intents WHERE run_id = ? ORDER BY proposed_at ASC, rowid ASC`)
      .all(runId) as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  listForStep(runId: string, stepId: string): readonly ActionIntentRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM action_intents WHERE run_id = ? AND step_id = ? ORDER BY proposed_at ASC, rowid ASC`)
      .all(runId, stepId) as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  listByStatus(runId: string, status: ActionStatus): readonly ActionIntentRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM action_intents WHERE run_id = ? AND status = ? ORDER BY proposed_at ASC`)
      .all(runId, status) as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  listExecuting(): readonly ActionIntentRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM action_intents WHERE status IN ('executing', 'prepared')`)
      .all() as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  updateStatus(actionId: string, status: ActionStatus, at: string): void {
    const result = this.db
      .prepare(`UPDATE action_intents SET status = ?, updated_at = ? WHERE action_id = ?`)
      .run(status, at, actionId);
    if (Number(result.changes) === 0) {
      throw new StorageError("storage/constraint-violation", `unknown action ${actionId.slice(0, 8)}`);
    }
  }

  setApproval(actionId: string, approvalId: string, at: string): void {
    this.db
      .prepare(`UPDATE action_intents SET approval_id = ?, updated_at = ? WHERE action_id = ?`)
      .run(approvalId, at, actionId);
  }

  setFingerprint(actionId: string, fingerprint: string): void {
    this.db.prepare(`UPDATE action_intents SET fingerprint = ? WHERE action_id = ?`).run(fingerprint, actionId);
  }

  bumpAttempt(actionId: string, at: string): void {
    this.db
      .prepare(`UPDATE action_intents SET attempt = attempt + 1, updated_at = ? WHERE action_id = ?`)
      .run(at, actionId);
  }

  countForRun(runId: string): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM action_intents WHERE run_id = ?`).get(runId) as { n: number };
    return Number(row.n);
  }

  private byId(actionId: string): Record<string, unknown> | undefined {
    return this.db.prepare(`SELECT * FROM action_intents WHERE action_id = ?`).get(actionId) as
      | Record<string, unknown>
      | undefined;
  }

  private rowToRecord(row: Record<string, unknown>): ActionIntentRecord {
    return ActionIntentRecordSchema.parse({
      actionId: rowString(row, "action_id"),
      runId: rowString(row, "run_id"),
      stepId: rowString(row, "step_id"),
      toolId: rowString(row, "tool_id"),
      schemaVersion: rowInt(row, "schema_version"),
      args: JSON.parse(rowString(row, "args_json")),
      targets: JSON.parse(rowString(row, "targets_json")),
      risk: rowString(row, "risk"),
      rationale: rowString(row, "rationale"),
      proposedAt: rowString(row, "proposed_at"),
      status: rowString(row, "status"),
      digest: rowString(row, "digest"),
      idempotencyKey: rowString(row, "idempotency_key"),
      approvalId: rowNullableString(row, "approval_id"),
      attempt: rowInt(row, "attempt"),
      updatedAt: rowString(row, "updated_at"),
    });
  }
}

export function makeActionRecord(input: {
  runId: string;
  stepId: string;
  toolId: string;
  schemaVersion: number;
  args: Record<string, unknown>;
  targets: readonly ResourceTarget[];
  risk: ActionIntentRecord["risk"];
  rationale: string;
  status: ActionStatus;
  attempt: number;
  proposedAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
  approvalId?: string | null;
  idempotencyKeySeed?: string;
}): ActionIntentRecord {
  const digest = computeActionDigest({
    runId: input.runId,
    stepId: input.stepId,
    toolId: input.toolId,
    schemaVersion: input.schemaVersion,
    args: input.args,
    targets: input.targets,
  });
  const key = input.idempotencyKeySeed ?? idempotencyKey(input.runId, input.stepId, digest);
  return {
    actionId: asActionId(`act-${digest.slice(7, 43)}`),
    runId: input.runId,
    stepId: input.stepId,
    toolId: input.toolId,
    schemaVersion: input.schemaVersion,
    args: JSON.parse(normalizedArgsJson(input.args)) as Record<string, unknown>,
    targets: [...input.targets],
    risk: input.risk,
    rationale: input.rationale,
    proposedAt: input.proposedAt,
    status: input.status,
    digest,
    idempotencyKey: key,
    approvalId: input.approvalId ?? null,
    attempt: input.attempt,
    updatedAt: input.updatedAt,
  };
}
