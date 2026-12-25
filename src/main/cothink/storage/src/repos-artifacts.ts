/**
 * Artifact, provenance, verification, invocation, usage, settings, and
 * recovery-card repositories.
 */

import {
  guessMimeType,
  artifactTitleFromPath,
  newArtifactId,
  newReconciliationId,
  nowIso,
  ArtifactRecordSchema,
  ProvenanceRecordSchema,
  ArtifactVerificationSchema,
  type ArtifactRecord,
  type ProvenanceRecord,
  type ArtifactVerification,
  type IsoTimestamp,
} from "@co-think/contracts";
import { rowString, rowNullableString, rowInt, rowBool, type SqliteDatabase } from "./db.js";

export class ArtifactRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  register(input: {
    runId: string;
    stepId: string;
    pathOrUri: string;
    contentHash: string;
    bytes: number;
    mimeType?: string;
    provenanceEventId: string;
    title?: string;
    status?: ArtifactRecord["status"];
    at: string;
  }): ArtifactRecord {
    const id = newArtifactId();
    const record: ArtifactRecord = {
      id,
      runId: input.runId,
      stepId: input.stepId,
      pathOrUri: input.pathOrUri,
      contentHash: input.contentHash,
      bytes: input.bytes,
      mimeType: input.mimeType ?? guessMimeType(input.pathOrUri),
      status: input.status ?? "committed",
      provenanceEventId: input.provenanceEventId,
      createdAt: input.at,
      updatedAt: input.at,
      title: input.title ?? artifactTitleFromPath(input.pathOrUri),
      userEdited: false,
    };
    this.db
      .prepare(
        `INSERT INTO artifacts (id, run_id, step_id, path_or_uri, content_hash, bytes, mime_type, status, provenance_event_id, created_at, updated_at, title, user_edited)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.runId,
        record.stepId,
        record.pathOrUri,
        record.contentHash,
        record.bytes,
        record.mimeType,
        record.status,
        record.provenanceEventId,
        record.createdAt,
        record.updatedAt,
        record.title,
        0,
      );
    return record;
  }

  get(artifactId: string): ArtifactRecord | null {
    const row = this.db.prepare(`SELECT * FROM artifacts WHERE id = ?`).get(artifactId) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.rowToRecord(row);
  }

  listForRun(runId: string): readonly ArtifactRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM artifacts WHERE run_id = ? ORDER BY created_at ASC`)
      .all(runId) as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  updateHash(artifactId: string, contentHash: string, bytes: number, status: ArtifactRecord["status"], at: string): void {
    this.db
      .prepare(`UPDATE artifacts SET content_hash = ?, bytes = ?, status = ?, updated_at = ? WHERE id = ?`)
      .run(contentHash, bytes, status, at, artifactId);
  }

  markStatus(artifactId: string, status: ArtifactRecord["status"], at: string): void {
    this.db.prepare(`UPDATE artifacts SET status = ?, updated_at = ? WHERE id = ?`).run(status, at, artifactId);
  }

  markUserEdited(artifactId: string, at: string): void {
    this.db.prepare(`UPDATE artifacts SET user_edited = 1, status = 'changed', updated_at = ? WHERE id = ?`).run(at, artifactId);
  }

  private rowToRecord(row: Record<string, unknown>): ArtifactRecord {
    return ArtifactRecordSchema.parse({
      id: rowString(row, "id"),
      runId: rowString(row, "run_id"),
      stepId: rowString(row, "step_id"),
      pathOrUri: rowString(row, "path_or_uri"),
      contentHash: rowString(row, "content_hash"),
      bytes: rowInt(row, "bytes"),
      mimeType: rowString(row, "mime_type"),
      status: rowString(row, "status"),
      provenanceEventId: rowString(row, "provenance_event_id"),
      createdAt: rowString(row, "created_at"),
      updatedAt: rowString(row, "updated_at"),
      title: rowString(row, "title"),
      userEdited: rowBool(row, "user_edited"),
    });
  }
}

export class ProvenanceRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  put(record: ProvenanceRecord): void {
    this.db
      .prepare(
        `INSERT INTO artifact_provenance
         (artifact_id, run_id, step_id, action_id, tool_id, model_config_summary, inputs_json, output_hash, verification_event_ids_json, created_at, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(artifact_id) DO UPDATE SET
           inputs_json = excluded.inputs_json,
           output_hash = excluded.output_hash,
           verification_event_ids_json = excluded.verification_event_ids_json,
           model_config_summary = excluded.model_config_summary,
           note = excluded.note`,
      )
      .run(
        record.artifactId,
        record.runId,
        record.stepId,
        record.actionId,
        record.toolId,
        record.modelConfigSummary,
        JSON.stringify(record.inputs),
        record.outputHash,
        JSON.stringify(record.verificationEventIds),
        record.createdAt,
        record.note,
      );
  }

  get(artifactId: string): ProvenanceRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM artifact_provenance WHERE artifact_id = ?`)
      .get(artifactId) as Record<string, unknown> | undefined;
    if (row === undefined) {
      return null;
    }
    return ProvenanceRecordSchema.parse({
      artifactId: rowString(row, "artifact_id"),
      runId: rowString(row, "run_id"),
      stepId: rowString(row, "step_id"),
      actionId: rowNullableString(row, "action_id"),
      toolId: rowNullableString(row, "tool_id"),
      modelConfigSummary: rowNullableString(row, "model_config_summary"),
      inputs: JSON.parse(rowString(row, "inputs_json")),
      outputHash: rowString(row, "output_hash"),
      verificationEventIds: JSON.parse(rowString(row, "verification_event_ids_json")),
      createdAt: rowString(row, "created_at"),
      note: rowNullableString(row, "note"),
    });
  }

  appendVerificationEvent(artifactId: string, eventId: string): void {
    const existing = this.get(artifactId);
    if (existing === null) {
      return;
    }
    const updated = [...existing.verificationEventIds, eventId].slice(-100);
    this.db
      .prepare(`UPDATE artifact_provenance SET verification_event_ids_json = ? WHERE artifact_id = ?`)
      .run(JSON.stringify(updated), artifactId);
  }
}

export class ArtifactVerificationRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  put(record: ArtifactVerification): void {
    this.db
      .prepare(
        `INSERT INTO artifact_verifications (artifact_id, all_passed, checks_json, verified_at, verification_bundle_id)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(artifact_id) DO UPDATE SET
           all_passed = excluded.all_passed,
           checks_json = excluded.checks_json,
           verified_at = excluded.verified_at,
           verification_bundle_id = excluded.verification_bundle_id`,
      )
      .run(record.artifactId, record.allPassed ? 1 : 0, JSON.stringify(record.checks), record.verifiedAt, record.verificationBundleId);
  }

  get(artifactId: string): ArtifactVerification | null {
    const row = this.db
      .prepare(`SELECT * FROM artifact_verifications WHERE artifact_id = ?`)
      .get(artifactId) as Record<string, unknown> | undefined;
    if (row === undefined) {
      return null;
    }
    return ArtifactVerificationSchema.parse({
      artifactId: rowString(row, "artifact_id"),
      allPassed: rowBool(row, "all_passed"),
      checks: JSON.parse(rowString(row, "checks_json")),
      verifiedAt: rowString(row, "verified_at"),
      verificationBundleId: rowString(row, "verification_bundle_id"),
    });
  }
}

export interface InvocationRow {
  readonly id: string;
  readonly runId: string;
  readonly stepId: string;
  readonly actionId: string;
  readonly toolId: string;
  readonly inputDigest: string;
  readonly idempotencyKey: string;
  readonly status: string;
  readonly attempt: number;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly resultDigest: string | null;
  readonly outputBytes: number;
  readonly errorCode: string | null;
  readonly detail: string | null;
  readonly reconciliationState: string | null;
}

export class InvocationRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  start(input: {
    id: string;
    runId: string;
    stepId: string;
    actionId: string;
    toolId: string;
    inputDigest: string;
    idempotencyKey: string;
    attempt: number;
    at: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO tool_invocations (id, run_id, step_id, action_id, tool_id, input_digest, idempotency_key, status, attempt, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
      )
      .run(input.id, input.runId, input.stepId, input.actionId, input.toolId, input.inputDigest, input.idempotencyKey, input.attempt, input.at);
  }

  finish(input: {
    id: string;
    status: "succeeded" | "failed" | "uncertain";
    resultDigest: string | null;
    outputBytes: number;
    errorCode: string | null;
    detail: string | null;
    at: string;
  }): void {
    this.db
      .prepare(
        `UPDATE tool_invocations SET status = ?, finished_at = ?, result_digest = ?, output_bytes = ?, error_code = ?, detail = ? WHERE id = ?`,
      )
      .run(input.status, input.at, input.resultDigest, input.outputBytes, input.errorCode, input.detail, input.id);
  }

  setReconciliationState(id: string, state: string): void {
    this.db.prepare(`UPDATE tool_invocations SET reconciliation_state = ? WHERE id = ?`).run(state, id);
  }

  get(id: string): InvocationRow | null {
    const row = this.db.prepare(`SELECT * FROM tool_invocations WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.rowToRecord(row);
  }

  findByIdempotencyKey(key: string): InvocationRow | null {
    const row = this.db
      .prepare(`SELECT * FROM tool_invocations WHERE idempotency_key = ? ORDER BY started_at DESC LIMIT 1`)
      .get(key) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.rowToRecord(row);
  }

  listForRun(runId: string): readonly InvocationRow[] {
    const rows = this.db
      .prepare(`SELECT * FROM tool_invocations WHERE run_id = ? ORDER BY started_at ASC`)
      .all(runId) as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  listRunning(): readonly InvocationRow[] {
    const rows = this.db.prepare(`SELECT * FROM tool_invocations WHERE status = 'running'`).all() as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  delete(id: string): void {
    this.db.prepare(`DELETE FROM tool_invocations WHERE id = ?`).run(id);
  }

  private rowToRecord(row: Record<string, unknown>): InvocationRow {
    return {
      id: rowString(row, "id"),
      runId: rowString(row, "run_id"),
      stepId: rowString(row, "step_id"),
      actionId: rowString(row, "action_id"),
      toolId: rowString(row, "tool_id"),
      inputDigest: rowString(row, "input_digest"),
      idempotencyKey: rowString(row, "idempotency_key"),
      status: rowString(row, "status"),
      attempt: rowInt(row, "attempt"),
      startedAt: rowString(row, "started_at"),
      finishedAt: rowNullableString(row, "finished_at"),
      resultDigest: rowNullableString(row, "result_digest"),
      outputBytes: rowInt(row, "output_bytes"),
      errorCode: rowNullableString(row, "error_code"),
      detail: rowNullableString(row, "detail"),
      reconciliationState: rowNullableString(row, "reconciliation_state"),
    };
  }
}

export class UsageRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  insert(input: {
    id: string;
    runId: string;
    provider: string;
    model: string;
    purpose: string;
    inputTokens: number;
    outputTokens: number;
    estimatedCostMicros: number | null;
    isEstimate: boolean;
    durationMs: number;
    at: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO usage_records (id, run_id, provider, model, purpose, input_tokens, output_tokens, estimated_cost_micros, is_estimate, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.runId,
        input.provider,
        input.model,
        input.purpose,
        input.inputTokens,
        input.outputTokens,
        input.estimatedCostMicros,
        input.isEstimate ? 1 : 0,
        input.durationMs,
        input.at,
      );
  }

  totalsForRun(runId: string): { inputTokens: number; outputTokens: number; costMicros: number | null; calls: number } {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output,
                COUNT(*) AS calls, SUM(estimated_cost_micros) AS cost FROM usage_records WHERE run_id = ?`,
      )
      .get(runId) as { input: number; output: number; calls: number; cost: number | null };
    return {
      inputTokens: Number(row.input),
      outputTokens: Number(row.output),
      calls: Number(row.calls),
      costMicros: row.cost === null ? null : Number(row.cost),
    };
  }
}

export class SettingsRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  get(key: string): unknown | undefined {
    const row = this.db.prepare(`SELECT value_json FROM settings WHERE key = ?`).get(key) as
      | { value_json: string }
      | undefined;
    if (row === undefined) {
      return undefined;
    }
    try {
      return JSON.parse(row.value_json);
    } catch {
      return undefined;
    }
  }

  set(key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value_json) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      )
      .run(key, JSON.stringify(value));
  }

  delete(key: string): void {
    this.db.prepare(`DELETE FROM settings WHERE key = ?`).run(key);
  }

  keys(): readonly string[] {
    const rows = this.db.prepare(`SELECT key FROM settings ORDER BY key`).all() as { key: string }[];
    return rows.map((row) => row.key);
  }
}

export interface RecoveryCardRow {
  readonly id: string;
  readonly runId: string;
  readonly runTitle: string;
  readonly actionId: string;
  readonly kind: string;
  readonly detail: string;
  readonly toolId: string;
  readonly targetSummary: string;
  readonly options: readonly string[];
  readonly status: "open" | "resolved";
  readonly createdAt: string;
  readonly resolvedAt: string | null;
  readonly resolution: string | null;
}

export class RecoveryCardRepository {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  open(input: {
    runId: string;
    runTitle: string;
    actionId: string;
    kind: string;
    detail: string;
    toolId: string;
    targetSummary: string;
    options: readonly string[];
    at: string;
  }): string {
    const id = newReconciliationId();
    this.db
      .prepare(
        `INSERT INTO recovery_cards (id, run_id, action_id, kind, detail, tool_id, target_summary, options_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      )
      .run(id, input.runId, input.actionId, input.kind, input.detail, input.toolId, input.targetSummary, JSON.stringify(input.options), input.at);
    return id;
  }

  listOpen(): readonly RecoveryCardRow[] {
    const rows = this.db
      .prepare(`SELECT * FROM recovery_cards WHERE status = 'open' ORDER BY created_at ASC`)
      .all() as Record<string, unknown>[];
    return rows.map((row) => this.rowToRecord(row));
  }

  resolve(cardId: string, resolution: string, at: IsoTimestamp): void {
    this.db
      .prepare(`UPDATE recovery_cards SET status = 'resolved', resolved_at = ?, resolution = ? WHERE id = ?`)
      .run(at, resolution, cardId);
  }

  private rowToRecord(row: Record<string, unknown>): RecoveryCardRow {
    return {
      id: rowString(row, "id"),
      runId: rowString(row, "run_id"),
      runTitle: this.runTitleOf(rowString(row, "run_id")),
      actionId: rowString(row, "action_id"),
      kind: rowString(row, "kind"),
      detail: rowString(row, "detail"),
      toolId: rowString(row, "tool_id"),
      targetSummary: rowString(row, "target_summary"),
      options: JSON.parse(rowString(row, "options_json")) as string[],
      status: rowString(row, "status") as RecoveryCardRow["status"],
      createdAt: rowString(row, "created_at"),
      resolvedAt: rowNullableString(row, "resolved_at"),
      resolution: rowNullableString(row, "resolution"),
    };
  }

  private runTitleOf(runId: string): string {
    const row = this.db.prepare(`SELECT title FROM runs WHERE id = ?`).get(runId) as { title: string } | undefined;
    return row?.title ?? runId.slice(0, 12);
  }
}
