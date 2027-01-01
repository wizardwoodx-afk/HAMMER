/**
 * SelfImpulse Enterprise Agent Platform — Connector: databricks
 * src/connectors/databricks/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Job (wire format before transform). */
export interface RawJobRow {
  [field: string]: unknown;
}

/** Normalized diff between two Job states. */
export interface JobDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw databricks wire row into a typed Job. */
export function transformJob(raw: RawJobRow): Partial<import('./types.js').Job> {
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
  assign('jobId', 'jo_bd', 'string');
  assign('name', 'name', 'string');
  assign('schedule', 'schedule', 'string');
  assign('lastRunState', 'las_tu_ntate', 'string');
  assign('avgDurationMs', 'av_guratio_ns', 'number');
  assign('ownerEmail', 'owne_rmail', 'string');
  assign('costPerRunUsd', 'cos_te_ru_nsd', 'number');
  return out as Partial<import('./types.js').Job>;
}

/** Dedup key for Job: stable identity across vendor pagination quirks. */
export function dedupKeyForJob(row: Partial<import('./types.js').Job>): string {
  return [row.jobId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Job states field by field. */
export function diffJob(entityId: string, before: Partial<import('./types.js').Job>, after: Partial<import('./types.js').Job>): JobDiff {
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
export function transformJobBatch(rows: readonly RawJobRow[]): Array<Partial<import('./types.js').Job>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Job>> = [];
  for (const raw of rows) {
    const transformed = transformJob(raw);
    const key = dedupKeyForJob(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for UnityCatalogGrant (wire format before transform). */
export interface RawUnityCatalogGrantRow {
  [field: string]: unknown;
}

/** Normalized diff between two UnityCatalogGrant states. */
export interface UnityCatalogGrantDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw databricks wire row into a typed UnityCatalogGrant. */
export function transformUnityCatalogGrant(raw: RawUnityCatalogGrantRow): Partial<import('./types.js').UnityCatalogGrant> {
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
  assign('grantId', 'gran_td', 'string');
  assign('principal', 'principal', 'string');
  assign('privilege', 'privilege', 'string');
  assign('securable', 'securable', 'string');
  assign('inherited', 'inherited', 'boolean');
  return out as Partial<import('./types.js').UnityCatalogGrant>;
}

/** Dedup key for UnityCatalogGrant: stable identity across vendor pagination quirks. */
export function dedupKeyForUnityCatalogGrant(row: Partial<import('./types.js').UnityCatalogGrant>): string {
  return [row.grantId].map((part) => String(part ?? '')).join('|');
}

/** Diff two UnityCatalogGrant states field by field. */
export function diffUnityCatalogGrant(entityId: string, before: Partial<import('./types.js').UnityCatalogGrant>, after: Partial<import('./types.js').UnityCatalogGrant>): UnityCatalogGrantDiff {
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
export function transformUnityCatalogGrantBatch(rows: readonly RawUnityCatalogGrantRow[]): Array<Partial<import('./types.js').UnityCatalogGrant>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').UnityCatalogGrant>> = [];
  for (const raw of rows) {
    const transformed = transformUnityCatalogGrant(raw);
    const key = dedupKeyForUnityCatalogGrant(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

