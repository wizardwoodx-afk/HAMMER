/**
 * SelfImpulse Enterprise Agent Platform — Connector: aembit
 * src/connectors/aembit/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Workload (wire format before transform). */
export interface RawWorkloadRow {
  [field: string]: unknown;
}

/** Normalized diff between two Workload states. */
export interface WorkloadDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw aembit wire row into a typed Workload. */
export function transformWorkload(raw: RawWorkloadRow): Partial<import('./types.js').Workload> {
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
  assign('workloadId', 'workloa_dd', 'string');
  assign('name', 'name', 'string');
  assign('identityType', 'identit_yype', 'string');
  assign('trustPolicy', 'trus_tolicy', 'string');
  assign('attestation', 'attestation', 'string');
  assign('lastSeen', 'las_teen', 'string');
  return out as Partial<import('./types.js').Workload>;
}

/** Dedup key for Workload: stable identity across vendor pagination quirks. */
export function dedupKeyForWorkload(row: Partial<import('./types.js').Workload>): string {
  return [row.workloadId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Workload states field by field. */
export function diffWorkload(entityId: string, before: Partial<import('./types.js').Workload>, after: Partial<import('./types.js').Workload>): WorkloadDiff {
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
export function transformWorkloadBatch(rows: readonly RawWorkloadRow[]): Array<Partial<import('./types.js').Workload>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Workload>> = [];
  for (const raw of rows) {
    const transformed = transformWorkload(raw);
    const key = dedupKeyForWorkload(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for AccessPolicy (wire format before transform). */
export interface RawAccessPolicyRow {
  [field: string]: unknown;
}

/** Normalized diff between two AccessPolicy states. */
export interface AccessPolicyDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw aembit wire row into a typed AccessPolicy. */
export function transformAccessPolicy(raw: RawAccessPolicyRow): Partial<import('./types.js').AccessPolicy> {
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
  assign('policyId', 'polic_yd', 'string');
  assign('name', 'name', 'string');
  assign('allowedWorkloads', 'allowe_dorkloads', 'string');
  assign('targetResource', 'targe_tesource', 'string');
  assign('conditions', 'conditions', 'string');
  assign('mode', 'mode', 'string');
  return out as Partial<import('./types.js').AccessPolicy>;
}

/** Dedup key for AccessPolicy: stable identity across vendor pagination quirks. */
export function dedupKeyForAccessPolicy(row: Partial<import('./types.js').AccessPolicy>): string {
  return [row.policyId].map((part) => String(part ?? '')).join('|');
}

/** Diff two AccessPolicy states field by field. */
export function diffAccessPolicy(entityId: string, before: Partial<import('./types.js').AccessPolicy>, after: Partial<import('./types.js').AccessPolicy>): AccessPolicyDiff {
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
export function transformAccessPolicyBatch(rows: readonly RawAccessPolicyRow[]): Array<Partial<import('./types.js').AccessPolicy>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').AccessPolicy>> = [];
  for (const raw of rows) {
    const transformed = transformAccessPolicy(raw);
    const key = dedupKeyForAccessPolicy(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

