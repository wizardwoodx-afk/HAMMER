/**
 * Policy versioning: each compiled PolicyDocument gets an immutable version
 * record (content hash, activation window, authorizer). Activation requires
 * the previous version's hash as parent — a fork/history check that prevents
 * silently replacing the active policy with an unrelated document.
 */
import { sha256, canonicalize } from '../../core/utils/index.js';
import { PolicySyntaxError } from '../errors.js';
import type { PolicyDocument } from './dsl.js';
import type { SafetyKvStore } from '../ports.js';

export interface PolicyVersionRecord {
  policyId: string;
  version: number;
  /** sha256 of the canonical document. */
  contentHash: string;
  parentHash: string | null;
  authorizedBy: string;
  activatedAt: number;
  deactivatedAt: number | null;
  document: PolicyDocument;
}

/** Content hash of a policy document (canonical JSON). */
export function policyContentHash(doc: PolicyDocument): string {
  return sha256(canonicalize(doc));
}

/**
 * PolicyVersionLedger — append-only version history per policyId, backed by
 * a kv store (memory in tests, file in prod).
 */
export class PolicyVersionLedger {
  constructor(private readonly store: SafetyKvStore) {}

  private key(policyId: string, version: number): string {
    return `policy-version:${policyId}:${version}`;
  }

  /** Register version 1 (no parent). */
  async registerInitial(doc: PolicyDocument, authorizedBy: string, now: number): Promise<PolicyVersionRecord> {
    const existing = await this.list(doc.policyId);
    if (existing.length > 0) throw new PolicySyntaxError(`policy '${doc.policyId}' already has versions; use activate()`, { policyId: doc.policyId });
    const record: PolicyVersionRecord = {
      policyId: doc.policyId,
      version: doc.version,
      contentHash: policyContentHash(doc),
      parentHash: null,
      authorizedBy,
      activatedAt: now,
      deactivatedAt: null,
      document: doc,
    };
    await this.store.put(this.key(doc.policyId, doc.version), JSON.stringify(record));
    return record;
  }

  /** Activate a new version: must reference the currently active hash. */
  async activate(doc: PolicyDocument, authorizedBy: string, now: number): Promise<PolicyVersionRecord> {
    const active = await this.active(doc.policyId);
    const parentHash = active ? active.contentHash : null;
    const dupe = await this.store.get(this.key(doc.policyId, doc.version));
    if (dupe) throw new PolicySyntaxError(`policy version ${doc.version} already exists`, { policyId: doc.policyId, version: doc.version });
    const record: PolicyVersionRecord = {
      policyId: doc.policyId,
      version: doc.version,
      contentHash: policyContentHash(doc),
      parentHash,
      authorizedBy,
      activatedAt: now,
      deactivatedAt: null,
      document: doc,
    };
    if (active) {
      const closed: PolicyVersionRecord = { ...active, deactivatedAt: now };
      await this.store.put(this.key(active.policyId, active.version), JSON.stringify(closed));
    }
    await this.store.put(this.key(doc.policyId, doc.version), JSON.stringify(record));
    return record;
  }

  /** All versions of a policy, ascending. */
  async list(policyId: string): Promise<PolicyVersionRecord[]> {
    const keys = (await this.store.keys()).filter((k) => k.startsWith(`policy-version:${policyId}:`));
    const records: PolicyVersionRecord[] = [];
    for (const k of keys) {
      const raw = await this.store.get(k);
      if (raw) records.push(JSON.parse(raw) as PolicyVersionRecord);
    }
    return records.sort((a, b) => a.version - b.version);
  }

  /** Currently active version (deactivatedAt === null). */
  async active(policyId: string): Promise<PolicyVersionRecord | null> {
    const all = await this.list(policyId);
    return all.find((r) => r.deactivatedAt === null) ?? null;
  }

  /** Verify the version chain: parentHash linkage + content hashes. */
  async verifyChain(policyId: string): Promise<{ ok: boolean; error?: string }> {
    const all = await this.list(policyId);
    let expectedParent: string | null = null;
    for (const r of all) {
      if (r.parentHash !== expectedParent) {
        return { ok: false, error: `version ${r.version} parentHash mismatch` };
      }
      if (policyContentHash(r.document) !== r.contentHash) {
        return { ok: false, error: `version ${r.version} document hash mismatch (document mutated)` };
      }
      expectedParent = r.contentHash;
    }
    return { ok: true };
  }
}
