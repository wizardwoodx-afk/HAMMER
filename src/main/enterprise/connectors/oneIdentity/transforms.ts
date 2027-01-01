/**
 * SelfImpulse Enterprise Agent Platform — Connector: oneIdentity
 * src/connectors/oneIdentity/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for AccessRequest (wire format before transform). */
export interface RawAccessRequestRow {
  [field: string]: unknown;
}

/** Normalized diff between two AccessRequest states. */
export interface AccessRequestDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw oneIdentity wire row into a typed AccessRequest. */
export function transformAccessRequest(raw: RawAccessRequestRow): Partial<import('./types.js').AccessRequest> {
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
  assign('requestId', 'reques_td', 'string');
  assign('requester', 'requester', 'string');
  assign('targetIdentity', 'targe_tdentity', 'string');
  assign('entitlements', 'entitlements', 'string');
  assign('status', 'status', 'string');
  assign('justification', 'justification', 'string');
  return out as Partial<import('./types.js').AccessRequest>;
}

/** Dedup key for AccessRequest: stable identity across vendor pagination quirks. */
export function dedupKeyForAccessRequest(row: Partial<import('./types.js').AccessRequest>): string {
  return [row.requestId].map((part) => String(part ?? '')).join('|');
}

/** Diff two AccessRequest states field by field. */
export function diffAccessRequest(entityId: string, before: Partial<import('./types.js').AccessRequest>, after: Partial<import('./types.js').AccessRequest>): AccessRequestDiff {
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
export function transformAccessRequestBatch(rows: readonly RawAccessRequestRow[]): Array<Partial<import('./types.js').AccessRequest>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').AccessRequest>> = [];
  for (const raw of rows) {
    const transformed = transformAccessRequest(raw);
    const key = dedupKeyForAccessRequest(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for BirthrightRole (wire format before transform). */
export interface RawBirthrightRoleRow {
  [field: string]: unknown;
}

/** Normalized diff between two BirthrightRole states. */
export interface BirthrightRoleDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw oneIdentity wire row into a typed BirthrightRole. */
export function transformBirthrightRole(raw: RawBirthrightRoleRow): Partial<import('./types.js').BirthrightRole> {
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
  assign('roleId', 'rol_ed', 'string');
  assign('name', 'name', 'string');
  assign('entitlements', 'entitlements', 'string');
  assign('assigneeCount', 'assigne_eount', 'number');
  assign('lastReviewed', 'las_teviewed', 'string');
  return out as Partial<import('./types.js').BirthrightRole>;
}

/** Dedup key for BirthrightRole: stable identity across vendor pagination quirks. */
export function dedupKeyForBirthrightRole(row: Partial<import('./types.js').BirthrightRole>): string {
  return [row.roleId].map((part) => String(part ?? '')).join('|');
}

/** Diff two BirthrightRole states field by field. */
export function diffBirthrightRole(entityId: string, before: Partial<import('./types.js').BirthrightRole>, after: Partial<import('./types.js').BirthrightRole>): BirthrightRoleDiff {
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
export function transformBirthrightRoleBatch(rows: readonly RawBirthrightRoleRow[]): Array<Partial<import('./types.js').BirthrightRole>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').BirthrightRole>> = [];
  for (const raw of rows) {
    const transformed = transformBirthrightRole(raw);
    const key = dedupKeyForBirthrightRole(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

