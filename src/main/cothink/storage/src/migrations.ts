/**
 * Migrations. Versioned, ordered, transactional; each migration records its
 * application in `schema_migrations`. The v1 schema is the full production
 * layout (blueprint §6.4, §15.1) including projections, recovery cards, the
 * reconciliation journal, and the FTS index.
 */

import { StorageError, type SqliteDatabase } from "./db.js";

export interface MigrationDefinition {
  readonly id: number;
  readonly name: string;
  readonly statements: readonly string[];
}

export const MIGRATIONS: readonly MigrationDefinition[] = [
  {
    id: 1,
    name: "initial-schema",
    statements: [
      `CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        goal TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        model_config_ref TEXT,
        contract_version INTEGER NOT NULL DEFAULT 0,
        generation INTEGER NOT NULL DEFAULT 1,
        budget_json TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS run_events (
        run_id TEXT NOT NULL REFERENCES runs(id),
        seq INTEGER NOT NULL,
        event_id TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL,
        schema_version INTEGER NOT NULL,
        recorded_at TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        redaction_version INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (run_id, seq)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_run_events_type ON run_events(event_type)`,
      `CREATE INDEX IF NOT EXISTS idx_run_events_recorded ON run_events(recorded_at)`,
      `CREATE VIRTUAL TABLE IF NOT EXISTS event_fts USING fts5(searchable_text)`,
      `CREATE TABLE IF NOT EXISTS run_projection (
        run_id TEXT PRIMARY KEY REFERENCES runs(id),
        status TEXT NOT NULL,
        event_count INTEGER NOT NULL DEFAULT 0,
        last_seq INTEGER NOT NULL DEFAULT -1,
        step_counts_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS plan_versions (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id),
        revision INTEGER NOT NULL,
        schema_version INTEGER NOT NULL,
        plan_json TEXT NOT NULL,
        created_by TEXT NOT NULL,
        change_summary TEXT NOT NULL,
        replaces_revision INTEGER,
        created_at TEXT NOT NULL,
        UNIQUE (run_id, revision)
      )`,
      `CREATE TABLE IF NOT EXISTS action_intents (
        action_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id),
        step_id TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        schema_version INTEGER NOT NULL,
        args_json TEXT NOT NULL,
        targets_json TEXT NOT NULL,
        risk TEXT NOT NULL,
        rationale TEXT NOT NULL,
        digest TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        approval_id TEXT,
        attempt INTEGER NOT NULL DEFAULT 1,
        proposed_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expected_resource_version TEXT,
        lock_ids_json TEXT NOT NULL DEFAULT '[]'
      )`,
      `CREATE INDEX IF NOT EXISTS idx_actions_run_status ON action_intents(run_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_actions_step ON action_intents(run_id, step_id)`,
      `CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        action_id TEXT NOT NULL,
        action_digest TEXT NOT NULL,
        verb TEXT NOT NULL,
        target_summary TEXT NOT NULL,
        content_preview TEXT,
        diff_preview TEXT,
        risk TEXT NOT NULL,
        reversible INTEGER NOT NULL,
        decision TEXT NOT NULL,
        policy_version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        decided_at TEXT,
        consumed_at TEXT,
        remember_scope TEXT NOT NULL DEFAULT 'none',
        feedback TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_approvals_decision ON approvals(decision)`,
      `CREATE INDEX IF NOT EXISTS idx_approvals_run ON approvals(run_id, decision)`,
      `CREATE TABLE IF NOT EXISTS workspace_grants (
        id TEXT PRIMARY KEY,
        canonical_root TEXT NOT NULL,
        label TEXT NOT NULL,
        operations_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT,
        source TEXT NOT NULL DEFAULT 'user-picker',
        note TEXT
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_grants_active_root ON workspace_grants(canonical_root) WHERE revoked_at IS NULL`,
      `CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id),
        step_id TEXT NOT NULL,
        path_or_uri TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        bytes INTEGER NOT NULL DEFAULT 0,
        mime_type TEXT NOT NULL,
        status TEXT NOT NULL,
        provenance_event_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        title TEXT NOT NULL,
        user_edited INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX IF NOT EXISTS idx_artifacts_run ON artifacts(run_id)`,
      `CREATE TABLE IF NOT EXISTS artifact_provenance (
        artifact_id TEXT PRIMARY KEY REFERENCES artifacts(id),
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        action_id TEXT,
        tool_id TEXT,
        model_config_summary TEXT,
        inputs_json TEXT NOT NULL,
        output_hash TEXT NOT NULL,
        verification_event_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        note TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS artifact_verifications (
        artifact_id TEXT PRIMARY KEY REFERENCES artifacts(id),
        all_passed INTEGER NOT NULL,
        checks_json TEXT NOT NULL,
        verified_at TEXT NOT NULL,
        verification_bundle_id TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS tool_invocations (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id),
        step_id TEXT NOT NULL,
        action_id TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        input_digest TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        status TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 1,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        result_digest TEXT,
        output_bytes INTEGER NOT NULL DEFAULT 0,
        error_code TEXT,
        detail TEXT,
        reconciliation_state TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_invocations_run ON tool_invocations(run_id)`,
      `CREATE INDEX IF NOT EXISTS idx_invocations_action ON tool_invocations(action_id)`,
      `CREATE TABLE IF NOT EXISTS skills (
        id TEXT PRIMARY KEY,
        dir_name TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        version TEXT,
        allowed_tools_json TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        metadata_bytes INTEGER NOT NULL DEFAULT 0,
        body_bytes INTEGER NOT NULL DEFAULT 0,
        installed_at TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        scripts_json TEXT NOT NULL DEFAULT '[]',
        asset_count INTEGER NOT NULL DEFAULT 0,
        warnings_json TEXT NOT NULL DEFAULT '[]'
      )`,
      `CREATE TABLE IF NOT EXISTS usage_records (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        purpose TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        estimated_cost_micros INTEGER,
        is_estimate INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_usage_run ON usage_records(run_id)`,
      `CREATE TABLE IF NOT EXISTS recovery_cards (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        action_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        detail TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        target_summary TEXT NOT NULL,
        options_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL,
        resolved_at TEXT,
        resolution TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_recovery_status ON recovery_cards(status)`,
      `CREATE TABLE IF NOT EXISTS reconciliation_journal (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        action_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        state_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      )`,
    ],
  },
  {
    id: 2,
    name: "event-fts-triggers-and-action-fingerprint",
    statements: [
      `ALTER TABLE action_intents ADD COLUMN fingerprint TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_actions_fingerprint ON action_intents(run_id, fingerprint)`,
      `CREATE INDEX IF NOT EXISTS idx_run_projection_status ON run_projection(status)`,
    ],
  },
  {
    id: 3,
    name: "workspace-file-index",
    statements: [
      `CREATE TABLE IF NOT EXISTS file_index (
        rowid INTEGER PRIMARY KEY,
        root TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        size INTEGER NOT NULL,
        modified_at TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        format TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_file_index_root ON file_index(root)`,
      `CREATE VIRTUAL TABLE IF NOT EXISTS file_fts USING fts5(searchable_text)`,
    ],
  },
  {
    id: 4,
    name: "metric-events",
    statements: [
      `CREATE TABLE IF NOT EXISTS metric_events (
        rowid INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        at TEXT NOT NULL,
        duration_ms INTEGER,
        labels_json TEXT NOT NULL DEFAULT '{}'
      )`,
      `CREATE INDEX IF NOT EXISTS idx_metric_events_kind ON metric_events(kind)`,
      `CREATE INDEX IF NOT EXISTS idx_metric_events_at ON metric_events(at)`,
    ],
  },
  {
    id: 5,
    name: "personal-workspace-domain",
    statements: [
      `CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 3,
        progress REAL NOT NULL DEFAULT 0,
        deadline TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_touched_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_goals_status ON goals(status, priority DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_goals_deadline ON goals(deadline)`,
      `CREATE TABLE IF NOT EXISTS opportunities (
        id TEXT PRIMARY KEY,
        goal_id TEXT,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        next_step TEXT NOT NULL,
        expected_benefit TEXT NOT NULL,
        missing_information_json TEXT NOT NULL DEFAULT '[]',
        source_refs_json TEXT NOT NULL DEFAULT '[]',
        source_event_ids_json TEXT NOT NULL DEFAULT '[]',
        score REAL NOT NULL,
        confidence REAL NOT NULL,
        status TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        decided_at TEXT,
        decision_reason TEXT,
        snoozed_until TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_opportunities_status ON opportunities(status, score DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_opportunities_goal ON opportunities(goal_id, status)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_opportunities_dedupe ON opportunities(goal_id, title, status)`,
      `CREATE TABLE IF NOT EXISTS attention_decisions (
        id TEXT PRIMARY KEY,
        opportunity_id TEXT NOT NULL,
        decision TEXT NOT NULL,
        reason TEXT NOT NULL,
        score REAL NOT NULL,
        budget_remaining INTEGER NOT NULL,
        decided_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_attention_decided ON attention_decisions(decided_at)`,
      `CREATE TABLE IF NOT EXISTS attention_feedback (
        id TEXT PRIMARY KEY,
        goal_id TEXT,
        kind TEXT NOT NULL,
        weight REAL NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_feedback_goal ON attention_feedback(goal_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS context_claims (
        id TEXT PRIMARY KEY,
        statement TEXT NOT NULL,
        subject TEXT NOT NULL,
        source_json TEXT NOT NULL,
        confidence REAL NOT NULL,
        trust TEXT NOT NULL,
        status TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT,
        last_used_at TEXT,
        supersedes_id TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_claims_subject ON context_claims(subject, status)`,
      `CREATE INDEX IF NOT EXISTS idx_claims_status ON context_claims(status, confidence DESC)`,
      `CREATE TABLE IF NOT EXISTS commitments (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        due_at TEXT NOT NULL,
        remind_at TEXT,
        source TEXT NOT NULL,
        goal_id TEXT,
        run_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        outcome_note TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_commitments_status ON commitments(status, due_at)`,
      `CREATE TABLE IF NOT EXISTS playbooks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        version INTEGER NOT NULL,
        category TEXT NOT NULL,
        inputs_json TEXT NOT NULL DEFAULT '[]',
        steps_json TEXT NOT NULL,
        completion_criteria_json TEXT NOT NULL DEFAULT '[]',
        built_in INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS routines (
        id TEXT PRIMARY KEY,
        playbook_id TEXT NOT NULL,
        name TEXT NOT NULL,
        cron TEXT NOT NULL,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        enabled INTEGER NOT NULL DEFAULT 1,
        goal_template TEXT NOT NULL,
        last_run_at TEXT,
        next_run_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_routines_enabled ON routines(enabled, next_run_at)`,
      `CREATE TABLE IF NOT EXISTS briefings (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        headline TEXT NOT NULL,
        generated_at TEXT NOT NULL,
        window_start TEXT NOT NULL,
        window_end TEXT NOT NULL,
        sections_json TEXT NOT NULL DEFAULT '[]',
        source_refs_json TEXT NOT NULL DEFAULT '[]'
      )`,
      `CREATE INDEX IF NOT EXISTS idx_briefings_generated ON briefings(generated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS connector_accounts (
        id TEXT PRIMARY KEY,
        connector_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        status TEXT NOT NULL,
        scopes_json TEXT NOT NULL DEFAULT '[]',
        kind TEXT NOT NULL DEFAULT 'custom',
        last_sync_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}'
      )`,
      `CREATE INDEX IF NOT EXISTS idx_connectors_status ON connector_accounts(status, kind)`,
      `CREATE TABLE IF NOT EXISTS handoff_capsules (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        source_app TEXT NOT NULL,
        run_id TEXT,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        surface TEXT NOT NULL,
        selfimpulse_mode TEXT NOT NULL,
        positions_json TEXT NOT NULL DEFAULT '[]',
        artifact_ids_json TEXT NOT NULL DEFAULT '[]',
        open_questions_json TEXT NOT NULL DEFAULT '[]',
        goal_id TEXT,
        expires_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_handoff_created ON handoff_capsules(created_at DESC)`,
    ],
  },
  {
    id: 6,
    name: "knowledge-depth",
    statements: [
      `ALTER TABLE context_claims ADD COLUMN sensitivity TEXT NOT NULL DEFAULT 'normal'`,
      `ALTER TABLE context_claims ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE context_claims ADD COLUMN session_id TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_claims_session ON context_claims(session_id)`,
      `CREATE TABLE IF NOT EXISTS knowledge_sources (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        root_path TEXT,
        consent_scope TEXT NOT NULL,
        revision TEXT,
        registered_at TEXT NOT NULL,
        revoked_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sources_revoked ON knowledge_sources(revoked_at)`,
      `CREATE TABLE IF NOT EXISTS claim_derivations (
        id TEXT PRIMARY KEY,
        claim_id TEXT NOT NULL,
        derived_from_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_derivations_from ON claim_derivations(derived_from_id)`,
      `CREATE INDEX IF NOT EXISTS idx_derivations_claim ON claim_derivations(claim_id)`,
      `CREATE TABLE IF NOT EXISTS claim_reviews (
        id TEXT PRIMARY KEY,
        claim_id TEXT NOT NULL,
        decision TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        decided_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_reviews_claim ON claim_reviews(claim_id, decided_at)`,
    ],
  },
  {
    id: 7,
    name: "commitment-drift",
    statements: [
      `ALTER TABLE commitments ADD COLUMN statement TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE commitments ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 1`,
      `ALTER TABLE commitments ADD COLUMN revision INTEGER NOT NULL DEFAULT 1`,
      `CREATE TABLE IF NOT EXISTS commitment_evidence (
        id TEXT PRIMARY KEY,
        commitment_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        ref TEXT NOT NULL,
        label TEXT NOT NULL,
        scope TEXT,
        observed_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_evidence_commitment ON commitment_evidence(commitment_id, observed_at)`,
      `CREATE TABLE IF NOT EXISTS commitment_dependencies (
        id TEXT PRIMARY KEY,
        commitment_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        scope TEXT,
        resolved_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_dependencies_commitment ON commitment_dependencies(commitment_id, status)`,
      `CREATE TABLE IF NOT EXISTS commitment_revisions (
        id TEXT PRIMARY KEY,
        commitment_id TEXT NOT NULL,
        field TEXT NOT NULL,
        from_value TEXT NOT NULL,
        to_value TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        by TEXT NOT NULL DEFAULT 'user',
        at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_revisions_commitment ON commitment_revisions(commitment_id, at)`,
      `CREATE TABLE IF NOT EXISTS drift_signals (
        id TEXT PRIMARY KEY,
        commitment_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'info',
        detail TEXT NOT NULL,
        suggested_next_step TEXT NOT NULL DEFAULT '',
        evidence_refs_json TEXT NOT NULL DEFAULT '[]',
        detected_at TEXT NOT NULL,
        acknowledged_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_drift_commitment ON drift_signals(commitment_id, detected_at)`,
      `CREATE INDEX IF NOT EXISTS idx_drift_open ON drift_signals(acknowledged_at, detected_at)`,
    ],
  },
  {
    id: 8,
    name: "connector-sync-state",
    statements: [
      `CREATE TABLE IF NOT EXISTS connector_sync_state (
        account_id TEXT PRIMARY KEY,
        cursor TEXT,
        provider_revision TEXT,
        last_success_at TEXT,
        failure_count INTEGER NOT NULL DEFAULT 0,
        backoff_until TEXT,
        updated_at TEXT NOT NULL
      )`,
    ],
  },
  {
    id: 9,
    name: "playbook-versioning",
    statements: [
      `CREATE TABLE IF NOT EXISTS playbook_versions (
        id TEXT PRIMARY KEY,
        playbook_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        status TEXT NOT NULL,
        definition_json TEXT NOT NULL,
        manifest_hash TEXT NOT NULL,
        fixtures_json TEXT NOT NULL DEFAULT '[]',
        reviewed_by TEXT,
        reviewed_at TEXT,
        requires_fresh_auth INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pb_versions_playbook ON playbook_versions(playbook_id, version DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_pb_versions_status ON playbook_versions(status)`,
      `CREATE TABLE IF NOT EXISTS playbook_reviews (
        id TEXT PRIMARY KEY,
        playbook_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        manifest_hash TEXT NOT NULL,
        decision TEXT NOT NULL,
        reviewer TEXT NOT NULL DEFAULT 'user',
        note TEXT NOT NULL DEFAULT '',
        at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pb_reviews_version ON playbook_reviews(version_id, at)`,
      `CREATE TABLE IF NOT EXISTS playbook_improvements (
        id TEXT PRIMARY KEY,
        playbook_id TEXT NOT NULL,
        based_on_version_id TEXT NOT NULL,
        run_id TEXT,
        failure_summary TEXT NOT NULL,
        proposed_change TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL,
        decided_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pb_improvements_playbook ON playbook_improvements(playbook_id, status)`,
    ],
  },
  {
    id: 10,
    name: "proactivity-depth",
    statements: [
      `CREATE TABLE IF NOT EXISTS signal_events (
        id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL,
        source_event_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        observed_at TEXT NOT NULL,
        occurred_at TEXT,
        source_revision TEXT,
        consent_scope_id TEXT NOT NULL,
        sensitivity TEXT NOT NULL DEFAULT 'normal',
        payload_ref TEXT NOT NULL,
        expires_at TEXT,
        deduplication_key TEXT NOT NULL,
        admitted INTEGER NOT NULL DEFAULT 0,
        reject_reason TEXT
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_signal_dedupe ON signal_events(deduplication_key)`,
      `CREATE INDEX IF NOT EXISTS idx_signal_observed ON signal_events(observed_at)`,
      `CREATE TABLE IF NOT EXISTS notification_decisions (
        id TEXT PRIMARY KEY,
        opportunity_id TEXT NOT NULL,
        policy_version TEXT NOT NULL,
        channel TEXT NOT NULL,
        decision TEXT NOT NULL,
        reason_codes_json TEXT NOT NULL DEFAULT '[]',
        source_revisions_json TEXT NOT NULL DEFAULT '[]',
        expires_at TEXT,
        budget_consumed INTEGER NOT NULL DEFAULT 0,
        decided_at TEXT NOT NULL,
        delivered_at TEXT,
        fresh_at_delivery INTEGER
      )`,
      `CREATE INDEX IF NOT EXISTS idx_notif_decided ON notification_decisions(decided_at)`,
      `CREATE INDEX IF NOT EXISTS idx_notif_undelivered ON notification_decisions(delivered_at, decided_at)`,
      `ALTER TABLE attention_feedback ADD COLUMN reason TEXT`,
    ],
  },
  {
    id: 11,
    name: "handoff-lifecycle",
    statements: [`ALTER TABLE handoff_capsules ADD COLUMN archived_at TEXT`],
  },
];

export interface MigrationResult {
  readonly applied: readonly number[];
  readonly alreadyCurrent: boolean;
  readonly finalVersion: number;
}

export function runMigrations(db: SqliteDatabase, now: string): MigrationResult {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  const appliedRows = db.prepare(`SELECT id FROM schema_migrations ORDER BY id`).all() as { id: number }[];
  const appliedIds = new Set(appliedRows.map((row) => row.id));
  const newlyApplied: number[] = [];
  for (const migration of MIGRATIONS) {
    if (appliedIds.has(migration.id)) {
      continue;
    }
    const appliedHere = db.transactionImmediate(() => {
      /* The pre-lock snapshot can be stale: another process may have applied
       * this migration while this one waited for the write lock. Re-check
       * inside the IMMEDIATE transaction before touching the schema, so a
       * first run raced by two processes does not replay DDL (an ALTER TABLE
       * would fail on the already-added column). */
      const already = db
        .prepare(`SELECT 1 AS applied FROM schema_migrations WHERE id = ?`)
        .get(migration.id);
      if (already) {
        return false;
      }
      for (const statement of migration.statements) {
        db.exec(statement);
      }
      db.prepare(`INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)`).run(
        migration.id,
        migration.name,
        now,
      );
      return true;
    });
    if (appliedHere) {
      newlyApplied.push(migration.id);
    }
  }
  const latest = MIGRATIONS.length > 0 ? MIGRATIONS[MIGRATIONS.length - 1]!.id : 0;
  return {
    applied: newlyApplied,
    alreadyCurrent: newlyApplied.length === 0,
    finalVersion: latest,
  };
}

export function currentSchemaVersion(db: SqliteDatabase): number {
  try {
    const row = db.prepare(`SELECT MAX(id) AS id FROM schema_migrations`).get() as { id: number | null } | undefined;
    return row?.id ?? 0;
  } catch (error) {
    throw new StorageError("storage/migration-failed", `schema_migrations unreadable: ${(error as Error).message}`);
  }
}

export function expectedSchemaVersion(): number {
  return MIGRATIONS.length > 0 ? MIGRATIONS[MIGRATIONS.length - 1]!.id : 0;
}

export function assertSchemaCurrent(db: SqliteDatabase): void {
  const current = currentSchemaVersion(db);
  const expected = expectedSchemaVersion();
  if (current !== expected) {
    throw new StorageError(
      "storage/migration-failed",
      `database schema v${current} but engine expects v${expected}; run migrations`,
    );
  }
}
