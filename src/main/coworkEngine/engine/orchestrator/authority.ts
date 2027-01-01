// orchestrator/authority.ts — mandate records and digest verification.

/**
 * A mandate is the authorization under which a mission runs. It records the
 * subject, the allowed capabilities, limits, issuer and expiry. Its integrity
 * is a digest over the canonical serialized fields, so a tampered scope or
 * limit is detected before any capability is granted.
 *
 * Digest and comparison primitives are injected through the host port. No
 * process-global state is used; mandates live entirely in the store.
 */

import { stableStringify } from '../shared/json';
import { domainError, err, ok, type OrchestratorDeps, type Result, type MandateRecord } from './types';

/** Input for issuing a mandate. */
export interface MandateInput {
  readonly missionId: string;
  readonly subject: string;
  readonly scope: ReadonlyArray<string>;
  readonly limits?: Readonly<Record<string, unknown>>;
  readonly issuedBy: string;
  readonly expiresAt?: string | null;
}

/** Result of verifying a mandate. */
export interface MandateVerification {
  readonly valid: boolean;
  readonly reasons: ReadonlyArray<string>;
}

/** Canonical material covered by the mandate digest. */
function digestMaterial(record: MandateRecord): string {
  return stableStringify({
    missionId: record.missionId,
    subject: record.subject,
    scope: [...record.scope].sort(),
    limits: record.limits,
    issuedBy: record.issuedBy,
    issuedAt: record.issuedAt,
    expiresAt: record.expiresAt,
  });
}

/**
 * Build the mandate API bound to a store and digest port.
 *
 * @param deps - injected host ports.
 * @returns issue, verify, authorize and revoke operations.
 */
export function createAuthority(deps: OrchestratorDeps) {
  const { store } = deps;

  /** Verify integrity, expiry and revocation of one mandate. */
  const verifyRecord = (record: MandateRecord): MandateVerification => {
    const reasons: string[] = [];
    if (!deps.digest.equals(record.digest, deps.digest.hash(digestMaterial(record)))) {
      reasons.push('digest_mismatch');
    }
    if (record.status === 'revoked') reasons.push('revoked');
    if (record.expiresAt !== null && Date.parse(record.expiresAt) <= Date.parse(deps.clock())) {
      reasons.push('expired');
    }
    return { valid: reasons.length === 0, reasons };
  };

  return {
    verifyRecord,

    /** Issue and persist a new active mandate. */
    async issue(input: MandateInput): Promise<Result<MandateRecord>> {
      if (typeof input.missionId !== 'string' || input.missionId.length === 0) {
        return err(domainError('INVALID_INPUT', 'Mandate requires a missionId.', { details: { field: 'missionId' } }));
      }
      if (typeof input.subject !== 'string' || input.subject.trim().length === 0) {
        return err(domainError('INVALID_INPUT', 'Mandate requires a subject.', { details: { field: 'subject' } }));
      }
      if (typeof input.issuedBy !== 'string' || input.issuedBy.trim().length === 0) {
        return err(domainError('INVALID_INPUT', 'Mandate requires an issuer.', { details: { field: 'issuedBy' } }));
      }
      const scope = [...new Set(input.scope.map((s) => s.trim()).filter((s) => s.length > 0))].sort();
      if (scope.length === 0) {
        return err(domainError('INVALID_INPUT', 'Mandate requires at least one capability in scope.', { details: { field: 'scope' } }));
      }
      if (input.expiresAt !== undefined && input.expiresAt !== null && !Number.isFinite(Date.parse(input.expiresAt))) {
        return err(domainError('INVALID_INPUT', 'expiresAt must be an ISO-8601 timestamp.', { details: { field: 'expiresAt' } }));
      }
      const issuedAt = deps.clock();
      const record: MandateRecord = {
        id: deps.newId('mandate'),
        missionId: input.missionId,
        subject: input.subject.trim(),
        scope,
        limits: input.limits ?? {},
        issuedBy: input.issuedBy.trim(),
        issuedAt,
        expiresAt: input.expiresAt ?? null,
        status: 'active',
        digest: '',
      };
      const withDigest: MandateRecord = { ...record, digest: deps.digest.hash(digestMaterial(record)) };
      return ok(await store.saveMandate(withDigest));
    },

    /** Verify a stored mandate by id. */
    async verify(mandateId: string): Promise<Result<MandateVerification>> {
      const record = await store.getMandate(mandateId);
      if (record === null) {
        return err(domainError('NOT_FOUND', `Mandate '${mandateId}' was not found.`, { details: { mandateId } }));
      }
      return ok(verifyRecord(record));
    },

    /** Grant a capability only when an active, intact mandate covers it. */
    async authorize(missionId: string, capability: string): Promise<Result<MandateRecord>> {
      const mandates = await store.listMandates(missionId);
      for (const record of mandates) {
        const verification = verifyRecord(record);
        if (!verification.valid) continue;
        const covered = record.scope.includes('*') || record.scope.includes(capability);
        if (!covered) continue;
        return ok(record);
      }
      return err(domainError('UNAUTHORIZED', `No active mandate for mission '${missionId}' covers '${capability}'.`, {
        details: { missionId, capability },
      }));
    },

    /** Revoke a mandate. The digest stays valid because status is not covered. */
    async revoke(mandateId: string): Promise<Result<MandateRecord>> {
      const record = await store.getMandate(mandateId);
      if (record === null) {
        return err(domainError('NOT_FOUND', `Mandate '${mandateId}' was not found.`, { details: { mandateId } }));
      }
      if (record.status === 'revoked') return ok(record);
      return ok(await store.saveMandate({ ...record, status: 'revoked' }));
    },
  };
}
