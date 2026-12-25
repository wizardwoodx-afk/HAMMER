import { createHash, randomUUID } from 'node:crypto'
import type {
  DeletionCertificate,
  ProvenanceEntry,
  TaintLabel,
  VaultMemoryFact,
  VaultMode,
} from '@shared/osContracts'
import type { Ed25519Keyring } from './vaultCrypto'
import type { VaultStore } from './vaultStore'

export type VaultStoreLookup = (vault: VaultMode) => VaultStore | undefined

/**
 * 4-Tier Temporal Knowledge Graph with contradiction superseding, untrusted-write
 * quarantine, fact locking, and 1-click source-scoped unlearning.
 * Backed by crash-safe SQLite WAL + AES-256-GCM when a VaultStore is attached.
 */
export class TemporalKnowledgeGraph {
  private readonly facts = new Map<string, VaultMemoryFact>()

  constructor(
    private readonly getStore?: VaultStoreLookup,
    private readonly keyring?: Ed25519Keyring
  ) {}

  private loadFactsForVault(vault: VaultMode): VaultMemoryFact[] {
    const store = this.getStore?.(vault)
    if (!store) {
      return [...this.facts.values()].filter((f) => f.vault === vault)
    }
    const rows = store
      .getDatabase()
      .prepare(`SELECT payload_enc FROM facts WHERE vault = ?`)
      .all(vault) as Array<{ payload_enc: string }>
    return rows.map((r) => store.decryptJson<VaultMemoryFact>(r.payload_enc))
  }

  private saveFactToStore(store: VaultStore, fact: VaultMemoryFact): void {
    const enc = store.encryptJson(fact)
    store
      .getDatabase()
      .prepare(
        `INSERT INTO facts (id, vault, subject, predicate, source_id, quarantined, valid_to, locked, payload_enc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           quarantined = excluded.quarantined,
           valid_to = excluded.valid_to,
           locked = excluded.locked,
           payload_enc = excluded.payload_enc`
      )
      .run(
        fact.id,
        fact.vault,
        fact.subject,
        fact.predicate,
        fact.sourceId,
        fact.quarantined ? 1 : 0,
        fact.validTo,
        fact.locked ? 1 : 0,
        enc
      )
  }

  upsertFact(input: {
    vault: VaultMode
    subject: string
    predicate: string
    object: string
    sourceId: string
    taint: TaintLabel
    nowIso?: string
  }): VaultMemoryFact {
    const nowIso = input.nowIso ?? new Date().toISOString()
    const quarantined = input.taint.startsWith('UNTRUSTED_')
    const id = `fact_${randomUUID().slice(0, 12)}`
    const store = this.getStore?.(input.vault)

    const existingList = this.loadFactsForVault(input.vault)
    if (!quarantined) {
      for (const existing of existingList) {
        if (
          existing.vault === input.vault &&
          !existing.quarantined &&
          !existing.locked &&
          existing.validTo === null &&
          existing.subject === input.subject &&
          existing.predicate === input.predicate &&
          existing.object !== input.object
        ) {
          existing.validTo = nowIso
          existing.supersededBy = id
          if (store) {
            this.saveFactToStore(store, existing)
          } else {
            this.facts.set(existing.id, existing)
          }
        }
      }
    }

    const fact: VaultMemoryFact = {
      id,
      vault: input.vault,
      subject: input.subject,
      predicate: input.predicate,
      object: input.object,
      validFrom: nowIso,
      validTo: null,
      supersededBy: null,
      sourceId: input.sourceId,
      taint: input.taint,
      quarantined,
      locked: false,
    }
    if (store) {
      const db = store.getDatabase()
      db.exec('BEGIN IMMEDIATE')
      try {
        this.saveFactToStore(store, fact)
        db.prepare(`INSERT OR IGNORE INTO source_links (source_id, node_id) VALUES (?, ?)`).run(
          input.sourceId,
          id
        )
        db.exec('COMMIT')
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
    } else {
      this.facts.set(id, fact)
    }
    return fact
  }

  lockFact(id: string, locked = true, vault?: VaultMode): boolean {
    if (this.getStore) {
      const targets: VaultMode[] = vault ? [vault] : ['personal', 'work']
      for (const v of targets) {
        const store = this.getStore(v)
        if (!store) continue
        const row = store
          .getDatabase()
          .prepare(`SELECT payload_enc FROM facts WHERE id = ?`)
          .get(id) as { payload_enc: string } | undefined
        if (row) {
          const f = store.decryptJson<VaultMemoryFact>(row.payload_enc)
          f.locked = locked
          this.saveFactToStore(store, f)
          return true
        }
      }
      return false
    }
    const f = this.facts.get(id)
    if (!f) return false
    f.locked = locked
    return true
  }

  promoteFromQuarantine(id: string, vault?: VaultMode): boolean {
    if (this.getStore) {
      const targets: VaultMode[] = vault ? [vault] : ['personal', 'work']
      for (const v of targets) {
        const store = this.getStore(v)
        if (!store) continue
        const row = store
          .getDatabase()
          .prepare(`SELECT payload_enc FROM facts WHERE id = ?`)
          .get(id) as { payload_enc: string } | undefined
        if (row) {
          const f = store.decryptJson<VaultMemoryFact>(row.payload_enc)
          f.quarantined = false
          this.saveFactToStore(store, f)
          return true
        }
      }
      return false
    }
    const f = this.facts.get(id)
    if (!f) return false
    f.quarantined = false
    return true
  }

  queryActive(vault: VaultMode): VaultMemoryFact[] {
    return this.loadFactsForVault(vault).filter((f) => !f.quarantined && f.validTo === null)
  }

  queryQuarantined(vault: VaultMode): VaultMemoryFact[] {
    return this.loadFactsForVault(vault).filter((f) => f.quarantined)
  }

  queryAll(vault: VaultMode): VaultMemoryFact[] {
    return this.loadFactsForVault(vault)
  }

  unlearnBySourceWithCert(
    vault: VaultMode,
    sourceId: string
  ): { removed: number; certificate: DeletionCertificate | null } {
    const store = this.getStore?.(vault)
    let removed = 0
    let certificate: DeletionCertificate | null = null

    if (store) {
      const db = store.getDatabase()
      db.exec('BEGIN IMMEDIATE')
      try {
        const res = db
          .prepare(`DELETE FROM facts WHERE vault = ? AND source_id = ?`)
          .run(vault, sourceId)
        removed = Number(res.changes ?? 0)
        db.prepare(`DELETE FROM source_links WHERE source_id = ?`).run(sourceId)

        if (this.keyring) {
          const kp = this.keyring.getOrCreateKeypair()
          const certId = `del_${randomUUID().slice(0, 12)}`
          const issuedAt = new Date().toISOString()
          const payload = JSON.stringify({ certId, vault, sourceId, deletedCount: removed, issuedAt })
          const sigEd25519 = this.keyring.sign(payload)
          certificate = {
            certId,
            vault,
            sourceId,
            deletedCount: removed,
            issuedAt,
            sigEd25519,
            publicKeyPem: kp.publicKeyPem,
          }
          db.prepare(
            `INSERT INTO deletion_certs (cert_id, vault, source_id, deleted_count, issued_at, sig_ed25519, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).run(certId, vault, sourceId, removed, issuedAt, sigEd25519, payload)
        }
        db.exec('COMMIT')
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
      return { removed, certificate }
    }

    for (const [id, f] of this.facts.entries()) {
      if (f.vault === vault && f.sourceId === sourceId) {
        this.facts.delete(id)
        removed += 1
      }
    }
    return { removed, certificate: null }
  }

  unlearnBySource(vault: VaultMode, sourceId: string): number {
    return this.unlearnBySourceWithCert(vault, sourceId).removed
  }

  listDeletionCertificates(vault: VaultMode): DeletionCertificate[] {
    const store = this.getStore?.(vault)
    if (!store) return []
    const rows = store
      .getDatabase()
      .prepare(
        `SELECT cert_id, vault, source_id, deleted_count, issued_at, sig_ed25519 FROM deletion_certs WHERE vault = ? ORDER BY issued_at DESC`
      )
      .all(vault) as Array<{
      cert_id: string
      vault: VaultMode
      source_id: string
      deleted_count: number
      issued_at: string
      sig_ed25519: string
    }>
    const pub = this.keyring?.getOrCreateKeypair().publicKeyPem ?? ''
    return rows.map((r) => ({
      certId: r.cert_id,
      vault: r.vault,
      sourceId: r.source_id,
      deletedCount: r.deleted_count,
      issuedAt: r.issued_at,
      sigEd25519: r.sig_ed25519,
      publicKeyPem: pub,
    }))
  }
}

/**
 * Append-only SHA-256 hash-chained Provenance Ledger with optional Ed25519 per-entry
 * signatures and SQLite WAL persistence (EU AI Act Art. 12 ready).
 */
export class ProvenanceHashLedger {
  private readonly entries: ProvenanceEntry[] = []

  constructor(
    private readonly getStore?: VaultStoreLookup,
    private readonly keyring?: Ed25519Keyring
  ) {}

  private loadEntries(vault?: VaultMode): ProvenanceEntry[] {
    if (!this.getStore) {
      return vault ? this.entries.filter((e) => e.vault === vault) : this.entries
    }
    const vaults: VaultMode[] = vault ? [vault] : ['personal', 'work']
    const all: ProvenanceEntry[] = []
    for (const v of vaults) {
      const store = this.getStore(v)
      if (!store) continue
      const rows = store
        .getDatabase()
        .prepare(
          `SELECT seq, ts, vault, actor_nhi, action, source_ids_json, prev_hash, hash, sig_ed25519
           FROM provenance_ledger WHERE vault = ? ORDER BY seq ASC`
        )
        .all(v) as Array<{
        seq: number
        ts: string
        vault: VaultMode
        actor_nhi: string
        action: string
        source_ids_json: string
        prev_hash: string
        hash: string
        sig_ed25519: string | null
      }>
      all.push(
        ...rows.map((r) => ({
          seq: r.seq,
          ts: r.ts,
          vault: r.vault,
          actorNhId: r.actor_nhi,
          action: r.action,
          sourceIds: JSON.parse(r.source_ids_json) as string[],
          prevHash: r.prev_hash,
          hash: r.hash,
          ...(r.sig_ed25519 ? { sigEd25519: r.sig_ed25519 } : {}),
        }))
      )
    }
    return all
  }

  append(
    vault: VaultMode,
    actorNhId: string,
    action: string,
    sourceIds: string[],
    ts = new Date().toISOString()
  ): ProvenanceEntry {
    const store = this.getStore?.(vault)
    if (store) {
      const db = store.getDatabase()
      db.exec('BEGIN IMMEDIATE')
      try {
        const last = db
          .prepare(`SELECT seq, hash FROM provenance_ledger ORDER BY seq DESC LIMIT 1`)
          .get() as { seq: number; hash: string } | undefined
        const seq = (last?.seq ?? 0) + 1
        const prevHash = last?.hash ?? 'GENESIS'
        const payload = JSON.stringify({ seq, ts, vault, actorNhId, action, sourceIds, prevHash })
        const hash = createHash('sha256').update(payload).digest('hex')
        const sigEd25519 = this.keyring ? this.keyring.sign(hash) : undefined
        db.prepare(
          `INSERT INTO provenance_ledger (seq, ts, vault, actor_nhi, action, source_ids_json, prev_hash, hash, sig_ed25519)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(seq, ts, vault, actorNhId, action, JSON.stringify(sourceIds), prevHash, hash, sigEd25519 ?? null)
        db.exec('COMMIT')
        return { seq, ts, vault, actorNhId, action, sourceIds, prevHash, hash, ...(sigEd25519 ? { sigEd25519 } : {}) }
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
    }

    const seq = this.entries.length + 1
    const prevHash = this.entries.at(-1)?.hash ?? 'GENESIS'
    const payload = JSON.stringify({ seq, ts, vault, actorNhId, action, sourceIds, prevHash })
    const hash = createHash('sha256').update(payload).digest('hex')
    const sigEd25519 = this.keyring ? this.keyring.sign(hash) : undefined
    const entry: ProvenanceEntry = {
      seq,
      ts,
      vault,
      actorNhId,
      action,
      sourceIds,
      prevHash,
      hash,
      ...(sigEd25519 ? { sigEd25519 } : {}),
    }
    this.entries.push(entry)
    return entry
  }

  verifyChain(vault?: VaultMode): { ok: boolean; brokenAtSeq?: number } {
    if (!vault && this.getStore) {
      for (const v of ['personal', 'work'] as const) {
        const res = this.verifyChain(v)
        if (!res.ok) return res
      }
      return { ok: true }
    }
    const list = this.loadEntries(vault)
    let expectedPrev = 'GENESIS'
    for (const e of list) {
      if (e.prevHash !== expectedPrev) return { ok: false, brokenAtSeq: e.seq }
      const expectedHash = createHash('sha256')
        .update(
          JSON.stringify({
            seq: e.seq,
            ts: e.ts,
            vault: e.vault,
            actorNhId: e.actorNhId,
            action: e.action,
            sourceIds: e.sourceIds,
            prevHash: e.prevHash,
          })
        )
        .digest('hex')
      if (e.hash !== expectedHash) return { ok: false, brokenAtSeq: e.seq }
      if (this.keyring) {
        if (!e.sigEd25519 || !this.keyring.verify(e.hash, e.sigEd25519)) {
          return { ok: false, brokenAtSeq: e.seq }
        }
      }
      expectedPrev = e.hash
    }
    return { ok: true }
  }

  exportJsonl(vault?: VaultMode): string {
    const list = this.loadEntries(vault)
    return list.map((e) => JSON.stringify(e)).join('\n')
  }

  getEntries(vault?: VaultMode): ProvenanceEntry[] {
    return this.loadEntries(vault)
  }
}
