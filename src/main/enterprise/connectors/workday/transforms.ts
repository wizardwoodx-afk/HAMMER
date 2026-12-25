/**
 * SelfImpulse Enterprise Agent Platform — Connector: workday
 * src/connectors/workday/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Worker (wire format before transform). */
export interface RawWorkerRow {
  [field: string]: unknown;
}

/** Normalized diff between two Worker states. */
export interface WorkerDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw workday wire row into a typed Worker. */
export function transformWorker(raw: RawWorkerRow): Partial<import('./types.js').Worker> {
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
  assign('workerId', 'worke_rd', 'string');
  assign('legalName', 'lega_lame', 'string');
  assign('email', 'email', 'string');
  assign('workerType', 'worke_rype', 'string');
  assign('managerId', 'manage_rd', 'string');
  assign('businessUnit', 'busines_snit', 'string');
  assign('startDate', 'star_tate', 'string');
  assign('terminationDate', 'terminatio_nate', 'string');
  assign('accessProfiles', 'acces_srofiles', 'string');
  return out as Partial<import('./types.js').Worker>;
}

/** Dedup key for Worker: stable identity across vendor pagination quirks. */
export function dedupKeyForWorker(row: Partial<import('./types.js').Worker>): string {
  return [row.workerId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Worker states field by field. */
export function diffWorker(entityId: string, before: Partial<import('./types.js').Worker>, after: Partial<import('./types.js').Worker>): WorkerDiff {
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
export function transformWorkerBatch(rows: readonly RawWorkerRow[]): Array<Partial<import('./types.js').Worker>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Worker>> = [];
  for (const raw of rows) {
    const transformed = transformWorker(raw);
    const key = dedupKeyForWorker(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Position (wire format before transform). */
export interface RawPositionRow {
  [field: string]: unknown;
}

/** Normalized diff between two Position states. */
export interface PositionDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw workday wire row into a typed Position. */
export function transformPosition(raw: RawPositionRow): Partial<import('./types.js').Position> {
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
  assign('positionId', 'positio_nd', 'string');
  assign('title', 'title', 'string');
  assign('jobFamily', 'jo_bamily', 'string');
  assign('location', 'location', 'string');
  assign('hiringManager', 'hirin_ganager', 'string');
  assign('status', 'status', 'string');
  assign('daysOpen', 'day_spen', 'number');
  return out as Partial<import('./types.js').Position>;
}

/** Dedup key for Position: stable identity across vendor pagination quirks. */
export function dedupKeyForPosition(row: Partial<import('./types.js').Position>): string {
  return [row.positionId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Position states field by field. */
export function diffPosition(entityId: string, before: Partial<import('./types.js').Position>, after: Partial<import('./types.js').Position>): PositionDiff {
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
export function transformPositionBatch(rows: readonly RawPositionRow[]): Array<Partial<import('./types.js').Position>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Position>> = [];
  for (const raw of rows) {
    const transformed = transformPosition(raw);
    const key = dedupKeyForPosition(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

