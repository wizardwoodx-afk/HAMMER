/**
 * trust/passports.ts — The artifact passport service (spec §4, §11; I5).
 *
 * Every loadable artifact (skill, workflow, tool patch, routing feature,
 * improver) carries a passport: the signed record binding an artifact
 * version to its content hash, lineage, source class, permissions, risk
 * tier, rollback target, improver version and expiry.
 *
 * I5 — "Nothing without a valid passport and signature loads" — is enforced
 * HERE, at verify time:
 *
 *   verify(passportId) → { valid: false, reason } for ANY of:
 *     - unknown passport id                      (never issued)
 *     - signature mismatch                       (record tampered after issue)
 *     - revoked                                  (poisoned source / revocation)
 *     - expired                                  (expires_at in the past)
 *
 *   plus, for the loader that actually reads artifact bytes:
 *
 *   verifyArtifactContent(passportId, content) → invalid when the content
 *   hash does not match the passport's `content_hash`.
 *
 * The service signs each passport at issue time with the injected signer
 * (the secret never leaves the signer). The signature covers the FULL
 * stored record, so tampering any field — content_hash included — breaks
 * verification. Passports are immutable after issue; the only later
 * transition is revocation (append-only list), driven by the release
 * controller's descendant walk (spec §11: revocation walks derived_from +
 * parent links and revokes every descendant of a bad source).
 */

import type {
  Iso8601,
  PassportRecord,
  PrefixedId,
  RiskTier,
  RsClock,
  SourceClass,
} from '../types';
import { contentHash, newId, nextSeq, stableStringify } from '../core';
import type { SignerPort } from './signer';

// ---------------------------------------------------------------------------
// Dependencies + service contract
// ---------------------------------------------------------------------------

/** What the passport service needs from its environment. */
export interface PassportServiceDeps {
  /** The platform clock (never `Date.now()` inside services). */
  readonly clock: RsClock;
  /** The tenant scope for issued passports (Trust Plane configuration). */
  readonly tenantId: string;
  /** The signer port (secret stays inside the signer — spec §3). */
  readonly signer: SignerPort;
}

/** One revocation decision (append-only audit trail). */
export interface PassportRevocation {
  readonly passport_id: PrefixedId;
  readonly reason: string;
  readonly by: string;
  readonly at: Iso8601;
}

/** The result of a passport verification (I5). */
export interface PassportVerification {
  readonly valid: boolean;
  readonly reason: string | null;
  readonly passport: PassportRecord | null;
}

/** The passport service surface (wired into TrustService by the container). */
export interface PassportService {
  /** Issue (and sign) a new passport. */
  issue(input: Omit<PassportRecord, 'id' | 'created_at' | 'schema_version'>): PassportRecord;
  /** Verify a passport by id: existence + signature + revocation + expiry (I5). */
  verify(passportId: PrefixedId): PassportVerification;
  /** Verify a passport AND the artifact content hash presented for it (I5). */
  verifyArtifactContent(passportId: PrefixedId, content: unknown): { readonly valid: boolean; readonly reason: string | null };
  /** Revoke a passport (idempotent). Driven by the release controller's walk. */
  revoke(passportId: PrefixedId, reason: string, by: string): boolean;
  /** Look up one stored passport (or null). */
  passport(passportId: PrefixedId): PassportRecord | null;
  /**
   * Is this passport revoked? Revocation is terminal (spec §5: a revoked
   * version is never reactivated), so release signing must consult this
   * before admitting a passport into a manifest (I5).
   */
  isRevoked(passportId: PrefixedId): boolean;
  /** All stored passports (the release controller walks lineage with this). */
  list(): readonly PassportRecord[];
  /** The append-only revocation list. */
  revocations(): readonly PassportRevocation[];
  /** Canonical content hash over artifact content (issue + verify use ONE function). */
  hashContent(content: unknown): string;
  /**
   * FAULT INJECTION (spec §18 footer: storage failure injection): corrupt a
   * stored passport the way disk damage or a rogue writer would. Production
   * code never calls this; tests use it to prove tampering is detected (I5).
   */
  simulateCorruption(passportId: PrefixedId, patch: Readonly<Partial<PassportRecord>>): void;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Valid risk tiers (spec §11 table). */
const RISK_TIERS: readonly RiskTier[] = ['T0', 'T1', 'T2', 'T3'];

/** Valid source classes (spec §4). */
const SOURCE_CLASSES: readonly SourceClass[] = [
  'human_authored', 'internal_verified', 'user_supplied', 'external', 'synthetic',
];

/** The platform content hash width (contentHash output is 16 hex chars). */
const CONTENT_HASH_PATTERN = /^[0-9a-f]{16}$/;

/**
 * Validate a passport issue request. Every field is checked because a
 * passport is a security primitive: garbage in = refused, not repaired.
 *
 * @throws Error naming the first invalid field.
 */
function validateIssueInput(input: Omit<PassportRecord, 'id' | 'created_at' | 'schema_version'>): void {
  if (typeof input.artifact_id !== 'string' || input.artifact_id.length === 0) {
    throw new Error('passport issue: artifact_id must be a non-empty string');
  }
  if (!Number.isInteger(input.version) || input.version < 1) {
    throw new Error('passport issue: version must be an integer >= 1');
  }
  if (typeof input.content_hash !== 'string' || !CONTENT_HASH_PATTERN.test(input.content_hash)) {
    throw new Error('passport issue: content_hash must be a 16-hex contentHash over the artifact content');
  }
  if (input.parent !== null && (typeof input.parent !== 'string' || input.parent.length === 0)) {
    throw new Error('passport issue: parent must be a passport id or null');
  }
  if (!Array.isArray(input.derived_from) || input.derived_from.some((id) => typeof id !== 'string' || id.length === 0)) {
    throw new Error('passport issue: derived_from must be an array of passport ids');
  }
  if (!SOURCE_CLASSES.includes(input.source_class)) {
    throw new Error(`passport issue: source_class must be one of ${SOURCE_CLASSES.join(', ')}`);
  }
  if (
    !Array.isArray(input.permissions)
    || input.permissions.some((p) => typeof p !== 'string' || p.length === 0)
    || new Set(input.permissions).size !== input.permissions.length
  ) {
    throw new Error('passport issue: permissions must be an array of unique non-empty strings');
  }
  if (!RISK_TIERS.includes(input.risk_tier)) {
    throw new Error(`passport issue: risk_tier must be one of ${RISK_TIERS.join(', ')}`);
  }
  if (input.rollback_to !== null && (typeof input.rollback_to !== 'string' || input.rollback_to.length === 0)) {
    throw new Error('passport issue: rollback_to must be a passport id or null');
  }
  if (input.improver_version !== null && (typeof input.improver_version !== 'string' || input.improver_version.length === 0)) {
    throw new Error('passport issue: improver_version must be a non-empty string or null');
  }
  if (input.expires_at !== null) {
    const ms = new Date(input.expires_at).getTime();
    if (typeof input.expires_at !== 'string' || Number.isNaN(ms)) {
      throw new Error('passport issue: expires_at must be an ISO-8601 string or null');
    }
  }
}

// ---------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------

/**
 * Create the passport service.
 *
 * @param deps Clock, tenant scope and the signer port.
 * @returns The {@link PassportService} instance.
 */
export function createPassportService(deps: PassportServiceDeps): PassportService {
  const passports = new Map<PrefixedId, PassportRecord>();
  const signatures = new Map<PrefixedId, string>();
  const revoked = new Map<PrefixedId, PassportRevocation>();
  const revocationLog: PassportRevocation[] = [];

  /** Is this passport's expiry in the past, per the platform clock? */
  const isExpired = (record: PassportRecord): boolean => {
    if (record.expires_at === null) return false;
    return new Date(record.expires_at).getTime() < new Date(deps.clock.now()).getTime();
  };

  /** Signature check over the record AS STORED (detects any tampering). */
  const signatureOk = (record: PassportRecord): boolean => {
    const signature = signatures.get(record.id);
    if (signature === undefined) return false;
    return deps.signer.verifyPayload(record, signature);
  };

  const service: PassportService = {
    issue(input) {
      validateIssueInput(input);
      const id = newId('passport', nextSeq());
      const record: PassportRecord = {
        ...input,
        id,
        tenant_id: deps.tenantId,
        created_at: deps.clock.now(),
        schema_version: 1,
      };
      if (passports.has(id)) {
        throw new Error(`passport issue: id collision on ${id}`);
      }
      passports.set(id, record);
      signatures.set(id, deps.signer.signPayload(record));
      return record;
    },

    verify(passportId) {
      const record = passports.get(passportId) ?? null;
      if (record === null) {
        return { valid: false, reason: `passport ${passportId} not found — nothing without a valid passport loads (I5)`, passport: null };
      }
      if (!signatureOk(record)) {
        return { valid: false, reason: 'signature mismatch: passport record tampered after issue (I5)', passport: record };
      }
      const revocation = revoked.get(passportId);
      if (revocation !== undefined) {
        return { valid: false, reason: `passport revoked: ${revocation.reason} (I5)`, passport: record };
      }
      if (isExpired(record)) {
        return { valid: false, reason: `passport expired at ${record.expires_at} (I5)`, passport: record };
      }
      return { valid: true, reason: null, passport: record };
    },

    verifyArtifactContent(passportId, content) {
      const base = service.verify(passportId);
      if (!base.valid || base.passport === null) {
        return { valid: false, reason: base.reason };
      }
      const actual = service.hashContent(content);
      if (actual !== base.passport.content_hash) {
        return {
          valid: false,
          reason: `content hash mismatch: artifact content hashes to ${actual}, passport declares ${base.passport.content_hash} (I5)`,
        };
      }
      return { valid: true, reason: null };
    },

    revoke(passportId, reason, by) {
      const record = passports.get(passportId);
      // Map.get returns undefined (not null) for a missing key — catch
      // both: revoking an unknown passport must refuse, never mint a
      // revocation entry for a record that does not exist.
      if (record === undefined || record === null) return false;
      if (revoked.has(passportId)) return true; // idempotent
      const entry: PassportRevocation = {
        passport_id: passportId,
        reason,
        by,
        at: deps.clock.now(),
      };
      revoked.set(passportId, entry);
      revocationLog.push(entry);
      return true;
    },

    passport(passportId) {
      return passports.get(passportId) ?? null;
    },

    isRevoked(passportId) {
      return revoked.has(passportId);
    },

    list() {
      return [...passports.values()];
    },

    revocations() {
      return [...revocationLog];
    },

    hashContent(content) {
      // Canonical: key-sorted stable stringify, then the platform content hash.
      // Issue and verification MUST use this same function, so a loader can
      // never be handed two different notions of "the artifact's hash".
      return contentHash(stableStringify(content));
    },

    simulateCorruption(passportId, patch) {
      const record = passports.get(passportId);
      // Map.get returns undefined (not null) for a missing key — the
      // fault-injection hook must throw on unknown passports, not write a
      // brand-new record under the requested id.
      if (record === undefined || record === null) {
        throw new Error(`simulateCorruption: unknown passport ${passportId}`);
      }
      // Fault injection intentionally writes possibly-invalid state (that is
      // what disk damage looks like); the assertion documents that this is
      // the corruption, not a production write path.
      passports.set(passportId, { ...record, ...patch } as PassportRecord);
    },
  };

  return service;
}
