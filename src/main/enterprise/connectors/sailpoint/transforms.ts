/**
 * SelfImpulse Enterprise Agent Platform — Connector: sailpoint
 * src/connectors/sailpoint/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Identity (wire format before transform). */
export interface RawIdentityRow {
  [field: string]: unknown;
}

/** Normalized diff between two Identity states. */
export interface IdentityDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw sailpoint wire row into a typed Identity. */
export function transformIdentity(raw: RawIdentityRow): Partial<import('./types.js').Identity> {
  const out: Record<string, unknown> = {};
  const assign = (target: string, source: string, kind: 'string' | 'number' | 'boolean' = 'string') => {
    const value = raw[source] !== undefined ? raw[source] : raw[target];
    if (value === undefined || value === null) return;
    if (kind === 'number') {
      const num = Number(value);
      if (!Number.isNaN(num)) out[target] = num;
    } else if (kind === 'boolean') {
      out[target] = value === true || value === 'true' || value === 1;
    } else {
      out[target] = String(value);
    }
  };
  assign('identityId', 'identit_yd', 'string');
  assign('displayName', 'displa_yame', 'string');
  assign('correlated', 'correlated', 'boolean');
  assign('entitlementCount', 'entitlemen_tount', 'number');
  assign('riskScore', 'ris_kcore', 'number');
  assign('manager', 'manager', 'string');
  return out as Partial<import('./types.js').Identity>;
}

/** Dedup key for Identity: stable identity across vendor pagination quirks. */
export function dedupKeyForIdentity(row: Partial<import('./types.js').Identity>): string {
  return [row.identityId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Identity states field by field. */
export function diffIdentity(entityId: string, before: Partial<import('./types.js').Identity>, after: Partial<import('./types.js').Identity>): IdentityDiff {
  const changed: string[] = [];
  const beforeRecord = before as unknown as Record<string, unknown>;
  const afterRecord = after as unknown as Record<string, unknown>;
  const fields = new Set([...Object.keys(beforeRecord), ...Object.keys(afterRecord)]);
  for (const field of fields) {
    if (JSON.stringify(beforeRecord[field]) !== JSON.stringify(afterRecord[field])) {
      changed.push(field);
    }
  }
  return { entityId, changedFields: changed, before: { ...beforeRecord }, after: { ...afterRecord } };
}

/** Batch transform with per-row masking hook application points. */
export function transformIdentityBatch(rows: readonly RawIdentityRow[]): Array<Partial<import('./types.js').Identity>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Identity>> = [];
  for (const raw of rows) {
    const transformed = transformIdentity(raw);
    const key = dedupKeyForIdentity(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Certification (wire format before transform). */
export interface RawCertificationRow {
  [field: string]: unknown;
}

/** Normalized diff between two Certification states. */
export interface CertificationDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw sailpoint wire row into a typed Certification. */
export function transformCertification(raw: RawCertificationRow): Partial<import('./types.js').Certification> {
  const out: Record<string, unknown> = {};
  const assign = (target: string, source: string, kind: 'string' | 'number' | 'boolean' = 'string') => {
    const value = raw[source] !== undefined ? raw[source] : raw[target];
    if (value === undefined || value === null) return;
    if (kind === 'number') {
      const num = Number(value);
      if (!Number.isNaN(num)) out[target] = num;
    } else if (kind === 'boolean') {
      out[target] = value === true || value === 'true' || value === 1;
    } else {
      out[target] = String(value);
    }
  };
  assign('certId', 'cer_td', 'string');
  assign('campaign', 'campaign', 'string');
  assign('phase', 'phase', 'string');
  assign('itemsTotal', 'item_sotal', 'number');
  assign('itemsRevoked', 'item_sevoked', 'number');
  assign('dueDate', 'du_eate', 'string');
  return out as Partial<import('./types.js').Certification>;
}

/** Dedup key for Certification: stable identity across vendor pagination quirks. */
export function dedupKeyForCertification(row: Partial<import('./types.js').Certification>): string {
  return [row.certId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Certification states field by field. */
export function diffCertification(entityId: string, before: Partial<import('./types.js').Certification>, after: Partial<import('./types.js').Certification>): CertificationDiff {
  const changed: string[] = [];
  const beforeRecord = before as unknown as Record<string, unknown>;
  const afterRecord = after as unknown as Record<string, unknown>;
  const fields = new Set([...Object.keys(beforeRecord), ...Object.keys(afterRecord)]);
  for (const field of fields) {
    if (JSON.stringify(beforeRecord[field]) !== JSON.stringify(afterRecord[field])) {
      changed.push(field);
    }
  }
  return { entityId, changedFields: changed, before: { ...beforeRecord }, after: { ...afterRecord } };
}

/** Batch transform with per-row masking hook application points. */
export function transformCertificationBatch(rows: readonly RawCertificationRow[]): Array<Partial<import('./types.js').Certification>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Certification>> = [];
  for (const raw of rows) {
    const transformed = transformCertification(raw);
    const key = dedupKeyForCertification(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

