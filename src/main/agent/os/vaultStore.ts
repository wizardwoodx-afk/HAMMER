import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { decryptAesGcm, encryptAesGcm, type EncryptedBlob } from './vaultCrypto'

/**
 * Crash-safe SQLite WAL store with AES-256-GCM payload encryption at rest.
 * Each vault (`personal`, `work`) owns a physically separate `vault.db` file.
 */
export class VaultStore {
  private readonly db: DatabaseSync
  private closed = false

  constructor(
    public readonly vaultRootDir: string,
    private readonly masterKey: Buffer
  ) {
    mkdirSync(vaultRootDir, { recursive: true })
    const dbPath = join(vaultRootDir, 'vault.db')
    this.db = new DatabaseSync(dbPath)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS kv_encrypted (
        k TEXT PRIMARY KEY,
        v_enc TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS facts (
        id TEXT PRIMARY KEY,
        vault TEXT NOT NULL,
        subject TEXT NOT NULL,
        predicate TEXT NOT NULL,
        source_id TEXT NOT NULL,
        quarantined INTEGER NOT NULL,
        valid_to TEXT,
        locked INTEGER NOT NULL,
        payload_enc TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_facts_vault_source ON facts(vault, source_id);

      CREATE TABLE IF NOT EXISTS provenance_ledger (
        seq INTEGER PRIMARY KEY,
        ts TEXT NOT NULL,
        vault TEXT NOT NULL,
        actor_nhi TEXT NOT NULL,
        action TEXT NOT NULL,
        source_ids_json TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL,
        sig_ed25519 TEXT
      );

      CREATE TABLE IF NOT EXISTS task_checkpoints (
        task_id TEXT PRIMARY KEY,
        vault TEXT NOT NULL,
        payload_enc TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY,
        vault TEXT NOT NULL,
        payload_enc TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mcp_pins (
        server_id TEXT PRIMARY KEY,
        schema_hash TEXT NOT NULL,
        schema_json TEXT NOT NULL,
        pinned_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS surrogate_audit (
        id TEXT PRIMARY KEY,
        vault TEXT NOT NULL,
        domain TEXT NOT NULL,
        verb TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS cow_commits (
        commit_id TEXT PRIMARY KEY,
        vault TEXT NOT NULL,
        target_root TEXT NOT NULL,
        committed_at TEXT NOT NULL,
        backups_enc TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS consumed_proposals (
        proposal_id TEXT PRIMARY KEY,
        consumed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS task_milestones (
        task_id TEXT NOT NULL,
        milestone TEXT NOT NULL,
        PRIMARY KEY(task_id, milestone)
      );

      CREATE TABLE IF NOT EXISTS busy_blocks (
        opaque_ref TEXT PRIMARY KEY,
        vault TEXT NOT NULL,
        start_iso TEXT NOT NULL,
        end_iso TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS airlock_logs (
        id TEXT PRIMARY KEY,
        from_vault TEXT NOT NULL,
        to_vault TEXT NOT NULL,
        rel_path TEXT NOT NULL,
        transferred_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS source_links (
        source_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        PRIMARY KEY(source_id, node_id)
      );

      CREATE TABLE IF NOT EXISTS otlp_spans (
        span_id TEXT PRIMARY KEY,
        trace_id TEXT NOT NULL,
        vault TEXT NOT NULL,
        ts TEXT NOT NULL,
        payload_enc TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS deletion_certs (
        cert_id TEXT PRIMARY KEY,
        vault TEXT NOT NULL,
        source_id TEXT NOT NULL,
        deleted_count INTEGER NOT NULL,
        issued_at TEXT NOT NULL,
        sig_ed25519 TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS human_tasks (
        id TEXT PRIMARY KEY,
        vault TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        assignee_role TEXT NOT NULL,
        created_at TEXT NOT NULL,
        signed_off_by TEXT,
        sig_ed25519 TEXT
      );
    `)
  }

  encryptJson(value: unknown): string {
    return JSON.stringify(encryptAesGcm(this.masterKey, JSON.stringify(value)))
  }

  decryptJson<T>(encStr: string): T {
    const blob = JSON.parse(encStr) as EncryptedBlob
    return JSON.parse(decryptAesGcm(this.masterKey, blob).toString('utf8')) as T
  }

  getDatabase(): DatabaseSync {
    if (this.closed) throw new Error('VaultStore is closed')
    return this.db
  }

  setKv(key: string, value: unknown): void {
    const enc = this.encryptJson(value)
    this.getDatabase()
      .prepare(
        `INSERT INTO kv_encrypted (k, v_enc, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(k) DO UPDATE SET v_enc = excluded.v_enc, updated_at = excluded.updated_at`
      )
      .run(key, enc, new Date().toISOString())
  }

  getKv<T>(key: string): T | null {
    const row = this.getDatabase().prepare(`SELECT v_enc FROM kv_encrypted WHERE k = ?`).get(key) as
      | { v_enc: string }
      | undefined
    if (!row) return null
    return this.decryptJson<T>(row.v_enc)
  }

  deleteKv(key: string): void {
    this.getDatabase().prepare(`DELETE FROM kv_encrypted WHERE k = ?`).run(key)
  }

  flush(): void {
    if (this.closed) return
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
    } catch {
      // Ignore if already closed
    }
  }

  close(): void {
    if (this.closed) return
    this.flush()
    this.db.close()
    this.closed = true
  }
}
