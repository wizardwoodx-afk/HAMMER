/**
 * SelfImpulse Enterprise Agent Platform — Connector: couchbase
 * src/connectors/couchbase/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Bucket (wire format before transform). */
export interface RawBucketRow {
  [field: string]: unknown;
}

/** Normalized diff between two Bucket states. */
export interface BucketDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw couchbase wire row into a typed Bucket. */
export function transformBucket(raw: RawBucketRow): Partial<import('./types.js').Bucket> {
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
  assign('bucketId', 'bucke_td', 'string');
  assign('ramQuotaMb', 'ra_muot_ab', 'number');
  assign('replicas', 'replicas', 'number');
  assign('evictionPolicy', 'evictio_nolicy', 'string');
  assign('durabilityLevel', 'durabilit_yevel', 'string');
  assign('itemCount', 'ite_mount', 'number');
  return out as Partial<import('./types.js').Bucket>;
}

/** Dedup key for Bucket: stable identity across vendor pagination quirks. */
export function dedupKeyForBucket(row: Partial<import('./types.js').Bucket>): string {
  return [row.bucketId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Bucket states field by field. */
export function diffBucket(entityId: string, before: Partial<import('./types.js').Bucket>, after: Partial<import('./types.js').Bucket>): BucketDiff {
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
export function transformBucketBatch(rows: readonly RawBucketRow[]): Array<Partial<import('./types.js').Bucket>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Bucket>> = [];
  for (const raw of rows) {
    const transformed = transformBucket(raw);
    const key = dedupKeyForBucket(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Scope (wire format before transform). */
export interface RawScopeRow {
  [field: string]: unknown;
}

/** Normalized diff between two Scope states. */
export interface ScopeDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw couchbase wire row into a typed Scope. */
export function transformScope(raw: RawScopeRow): Partial<import('./types.js').Scope> {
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
  assign('scopeId', 'scop_ed', 'string');
  assign('bucket', 'bucket', 'string');
  assign('collections', 'collections', 'string');
  assign('analyticsIndex', 'analytic_sndex', 'boolean');
  return out as Partial<import('./types.js').Scope>;
}

/** Dedup key for Scope: stable identity across vendor pagination quirks. */
export function dedupKeyForScope(row: Partial<import('./types.js').Scope>): string {
  return [row.scopeId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Scope states field by field. */
export function diffScope(entityId: string, before: Partial<import('./types.js').Scope>, after: Partial<import('./types.js').Scope>): ScopeDiff {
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
export function transformScopeBatch(rows: readonly RawScopeRow[]): Array<Partial<import('./types.js').Scope>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Scope>> = [];
  for (const raw of rows) {
    const transformed = transformScope(raw);
    const key = dedupKeyForScope(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

