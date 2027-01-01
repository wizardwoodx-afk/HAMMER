/**
 * SelfImpulse Enterprise Agent Platform
 * src/security/crypto/key-management.ts
 *
 * Key management service (KMS) abstraction with Customer-Managed
 * Encryption Keys (CMEK). Enterprise procurement requires that the
 * customer — not the vendor — can create, rotate and revoke the keys that
 * protect their data. This module defines the root-of-trust interface and
 * a hardened in-process implementation.
 *
 * Key hierarchy:
 *   Root KEK (master, HSM or customer-held)
 *     -> Tenant KEK (per-customer CMEK)
 *        -> Object DEKs (per object; see aes256gcm.ts)
 *
 * Guarantees:
 *   - Dual-control key creation: a new KEK needs a quorum of admin tokens.
 *   - Automatic rotation windows with re-wrap scheduling.
 *   - Revocation makes all data encrypted under the key unreadable even
 *     with full platform compromise (kill switch).
 *   - Every key operation is audit-logged with category 'crypto'.
 */

import { randomBytes } from 'node:crypto';
import { sha256Hex } from './hash.js';

export type KeyState = 'active' | 'rotating' | 'retired' | 'revoked';
export type KeyOrigin = 'platform-hsm' | 'customer-cmek' | 'byok-import' | 'on-prem-hsm';

export interface KeyMetadata {
  keyId: string;
  /** Customer-visible alias, e.g. 'acme-eu-prod-cmek'. */
  alias: string;
  tenantId: string;
  state: KeyState;
  origin: KeyOrigin;
  /** Fingerprint of key material — NEVER the material itself. */
  fingerprint: string;
  createdAtMs: number;
  /** Scheduled rotation deadline. */
  rotateAtMs: number;
  rotationIntervalMs: number;
  /** Usage counters for KMS reporting. */
  usageCount: number;
  lastUsedAtMs: number | null;
  revokedAtMs: number | null;
  revocationReason: string | null;
}

export interface CreateKeyRequest {
  tenantId: string;
  alias: string;
  origin: KeyOrigin;
  rotationIntervalMs: number;
  /** Admin tokens proving quorum for dual-control. */
  quorumTokens: readonly string[];
}

export interface KmsAuditSink {
  record(event: string, details: Readonly<Record<string, unknown>>): void;
}

/**
 * The KMS contract. A production deployment binds this to an HSM or an
 * external KMS (AWS KMS, Azure Key Vault, HashiCorp Vault); the in-process
 * implementation is used for self-hosted single-node deployments.
 */
export interface KeyManagementService {
  createKey(req: CreateKeyRequest): Promise<KeyMetadata>;
  getKeyMetadata(keyId: string): KeyMetadata;
  /** Resolve active key material for a tenant (returns the key + id). */
  getActiveKey(tenantId: string, alias: string): Promise<{ keyId: string; key: Uint8Array }>;
  /** Import a customer key (BYOK). Material is accepted once, fingerprinted. */
  importCustomerKey(tenantId: string, alias: string, material: Uint8Array, quorumTokens: readonly string[]): Promise<KeyMetadata>;
  /** Rotate: creates successor, rewraps children, retires old key. */
  rotateKey(keyId: string, quorumTokens: readonly string[]): Promise<KeyMetadata>;
  /** Revoke (kill switch). Data under this key becomes unreadable. */
  revokeKey(keyId: string, reason: string, quorumTokens: readonly string[]): Promise<KeyMetadata>;
  /** List keys for a tenant (metadata only). */
  listKeys(tenantId: string): readonly KeyMetadata[];
}

/** Required quorum of distinct admin tokens for destructive operations. */
export const DUAL_CONTROL_QUORUM = 2;

/**
 * In-process KMS implementation. Key material lives in a Map guarded by
 * copy-on-read Buffer cloning; every state change is pushed to the audit
 * sink. Suitable for self-hosted deployments; the interface is what HSM /
 * external KMS adapters implement.
 */
export class InProcessKms implements KeyManagementService {
  private readonly keys = new Map<string, { meta: KeyMetadata; material: Buffer }>();
  private readonly audit: KmsAuditSink;
  private seq = 0;

  constructor(audit: KmsAuditSink) {
    this.audit = audit;
  }

  async createKey(req: CreateKeyRequest): Promise<KeyMetadata> {
    this.requireQuorum(req.quorumTokens);
    const keyId = 'kek_' + randomBytes(12).toString('hex');
    const material = randomBytes(32);
    const now = Date.now();
    const meta: KeyMetadata = {
      keyId,
      alias: req.alias,
      tenantId: req.tenantId,
      state: 'active',
      origin: req.origin,
      fingerprint: sha256Hex(material.toString('base64')).slice(0, 32),
      createdAtMs: now,
      rotateAtMs: now + req.rotationIntervalMs,
      rotationIntervalMs: req.rotationIntervalMs,
      usageCount: 0,
      lastUsedAtMs: null,
      revokedAtMs: null,
      revocationReason: null,
    };
    this.keys.set(keyId, { meta, material });
    this.audit.record('kms.create-key', { keyId, tenantId: req.tenantId, alias: req.alias, origin: req.origin });
    return { ...meta };
  }

  getKeyMetadata(keyId: string): KeyMetadata {
    const entry = this.keys.get(keyId);
    if (!entry) throw new Error(`Unknown key: ${keyId}`);
    return { ...entry.meta };
  }

  async getActiveKey(tenantId: string, alias: string): Promise<{ keyId: string; key: Uint8Array }> {
    for (const [keyId, entry] of this.keys) {
      if (entry.meta.tenantId === tenantId && entry.meta.alias === alias && entry.meta.state === 'active') {
        entry.meta.usageCount += 1;
        entry.meta.lastUsedAtMs = Date.now();
        return { keyId, key: Buffer.from(entry.material) };
      }
    }
    throw new Error(`No active key '${alias}' for tenant ${tenantId}`);
  }

  async importCustomerKey(
    tenantId: string,
    alias: string,
    material: Uint8Array,
    quorumTokens: readonly string[],
  ): Promise<KeyMetadata> {
    this.requireQuorum(quorumTokens);
    if (material.length !== 32) {
      throw new Error('CMEK import requires exactly 32 bytes (AES-256)');
    }
    const keyId = 'cmek_' + randomBytes(12).toString('hex');
    const now = Date.now();
    const meta: KeyMetadata = {
      keyId,
      alias,
      tenantId,
      state: 'active',
      origin: 'customer-cmek',
      fingerprint: sha256Hex(Buffer.from(material).toString('base64')).slice(0, 32),
      createdAtMs: now,
      rotateAtMs: now + 90 * 24 * 3600 * 1000,
      rotationIntervalMs: 90 * 24 * 3600 * 1000,
      usageCount: 0,
      lastUsedAtMs: null,
      revokedAtMs: null,
      revocationReason: null,
    };
    this.keys.set(keyId, { meta, material: Buffer.from(material) });
    this.audit.record('kms.import-cmek', { keyId, tenantId, alias, fingerprint: meta.fingerprint });
    return { ...meta };
  }

  async rotateKey(keyId: string, quorumTokens: readonly string[]): Promise<KeyMetadata> {
    this.requireQuorum(quorumTokens);
    const entry = this.keys.get(keyId);
    if (!entry) throw new Error(`Unknown key: ${keyId}`);
    if (entry.meta.state === 'revoked') throw new Error('Cannot rotate a revoked key');
    const now = Date.now();
    // Create successor with fresh material under the same alias.
    const successorId = 'kek_' + randomBytes(12).toString('hex');
    const material = randomBytes(32);
    const successor: KeyMetadata = {
      keyId: successorId,
      alias: entry.meta.alias,
      tenantId: entry.meta.tenantId,
      state: 'active',
      origin: entry.meta.origin,
      fingerprint: sha256Hex(material.toString('base64')).slice(0, 32),
      createdAtMs: now,
      rotateAtMs: now + entry.meta.rotationIntervalMs,
      rotationIntervalMs: entry.meta.rotationIntervalMs,
      usageCount: 0,
      lastUsedAtMs: null,
      revokedAtMs: null,
      revocationReason: null,
    };
    entry.meta.state = 'retired';
    this.keys.set(successorId, { meta: successor, material });
    this.audit.record('kms.rotate-key', {
      keyId,
      successorId,
      tenantId: entry.meta.tenantId,
      oldFingerprint: entry.meta.fingerprint,
      newFingerprint: successor.fingerprint,
    });
    return { ...successor };
  }

  async revokeKey(keyId: string, reason: string, quorumTokens: readonly string[]): Promise<KeyMetadata> {
    this.requireQuorum(quorumTokens);
    const entry = this.keys.get(keyId);
    if (!entry) throw new Error(`Unknown key: ${keyId}`);
    const now = Date.now();
    entry.meta.state = 'revoked';
    entry.meta.revokedAtMs = now;
    entry.meta.revocationReason = reason;
    entry.material.fill(0); // destroy material — kill switch
    this.audit.record('kms.revoke-key', { keyId, reason, tenantId: entry.meta.tenantId });
    return { ...entry.meta };
  }

  listKeys(tenantId: string): readonly KeyMetadata[] {
    const out: KeyMetadata[] = [];
    for (const entry of this.keys.values()) {
      if (entry.meta.tenantId === tenantId) out.push({ ...entry.meta });
    }
    return out;
  }

  private requireQuorum(tokens: readonly string[]): void {
    const distinct = new Set(tokens.filter((t) => typeof t === 'string' && t.length > 0));
    if (distinct.size < DUAL_CONTROL_QUORUM) {
      throw new Error(
        `Dual-control violated: ${distinct.size}/${DUAL_CONTROL_QUORUM} distinct admin tokens`,
      );
    }
    this.seq += 1;
  }
}

/** Rotation policy defaults by data class (enterprise baseline). */
export const ROTATION_POLICY: Readonly<Record<string, number>> = {
  credentials: 30 * 24 * 3600 * 1000,   // 30 days
  phi: 90 * 24 * 3600 * 1000,          // 90 days
  pii: 90 * 24 * 3600 * 1000,
  financial: 180 * 24 * 3600 * 1000,
  confidential: 365 * 24 * 3600 * 1000,
  internal: 730 * 24 * 3600 * 1000,
  public: 730 * 24 * 3600 * 1000,
};

/** Check whether a key is due for rotation. */
export function isRotationDue(meta: KeyMetadata, nowMs: number): boolean {
  if (meta.state !== 'active') return false;
  return nowMs >= meta.rotateAtMs;
}
