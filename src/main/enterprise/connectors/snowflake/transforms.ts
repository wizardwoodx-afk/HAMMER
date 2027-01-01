/**
 * SelfImpulse Enterprise Agent Platform — Connector: snowflake
 * src/connectors/snowflake/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for SnowflakeTable (wire format before transform). */
export interface RawSnowflakeTableRow {
  [field: string]: unknown;
}

/** Normalized diff between two SnowflakeTable states. */
export interface SnowflakeTableDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw snowflake wire row into a typed SnowflakeTable. */
export function transformSnowflakeTable(raw: RawSnowflakeTableRow): Partial<import('./types.js').SnowflakeTable> {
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
  assign('tableId', 'tabl_ed', 'string');
  assign('rowCount', 'ro_wount', 'number');
  assign('bytes', 'bytes', 'number');
  assign('classificationTags', 'classificatio_nags', 'string');
  assign('rowAccessPolicy', 'ro_wcces_solicy', 'string');
  assign('lastAltered', 'las_tltered', 'string');
  return out as Partial<import('./types.js').SnowflakeTable>;
}

/** Dedup key for SnowflakeTable: stable identity across vendor pagination quirks. */
export function dedupKeyForSnowflakeTable(row: Partial<import('./types.js').SnowflakeTable>): string {
  return [row.tableId].map((part) => String(part ?? '')).join('|');
}

/** Diff two SnowflakeTable states field by field. */
export function diffSnowflakeTable(entityId: string, before: Partial<import('./types.js').SnowflakeTable>, after: Partial<import('./types.js').SnowflakeTable>): SnowflakeTableDiff {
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
export function transformSnowflakeTableBatch(rows: readonly RawSnowflakeTableRow[]): Array<Partial<import('./types.js').SnowflakeTable>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').SnowflakeTable>> = [];
  for (const raw of rows) {
    const transformed = transformSnowflakeTable(raw);
    const key = dedupKeyForSnowflakeTable(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Query (wire format before transform). */
export interface RawQueryRow {
  [field: string]: unknown;
}

/** Normalized diff between two Query states. */
export interface QueryDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw snowflake wire row into a typed Query. */
export function transformQuery(raw: RawQueryRow): Partial<import('./types.js').Query> {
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
  assign('queryId', 'quer_yd', 'string');
  assign('sql', 'sql', 'string');
  assign('warehouse', 'warehouse', 'string');
  assign('elapsedMs', 'elapse_ds', 'number');
  assign('rowsProduced', 'row_sroduced', 'number');
  assign('creditsUsed', 'credit_ssed', 'number');
  return out as Partial<import('./types.js').Query>;
}

/** Dedup key for Query: stable identity across vendor pagination quirks. */
export function dedupKeyForQuery(row: Partial<import('./types.js').Query>): string {
  return [row.queryId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Query states field by field. */
export function diffQuery(entityId: string, before: Partial<import('./types.js').Query>, after: Partial<import('./types.js').Query>): QueryDiff {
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
export function transformQueryBatch(rows: readonly RawQueryRow[]): Array<Partial<import('./types.js').Query>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Query>> = [];
  for (const raw of rows) {
    const transformed = transformQuery(raw);
    const key = dedupKeyForQuery(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

