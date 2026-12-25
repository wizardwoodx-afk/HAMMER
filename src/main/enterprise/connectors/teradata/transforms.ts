/**
 * SelfImpulse Enterprise Agent Platform — Connector: teradata
 * src/connectors/teradata/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for TeradataTable (wire format before transform). */
export interface RawTeradataTableRow {
  [field: string]: unknown;
}

/** Normalized diff between two TeradataTable states. */
export interface TeradataTableDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw teradata wire row into a typed TeradataTable. */
export function transformTeradataTable(raw: RawTeradataTableRow): Partial<import('./types.js').TeradataTable> {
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
  assign('lastStatsCollect', 'las_ttat_sollect', 'string');
  assign('skewFactor', 'ske_wactor', 'number');
  assign('dataClass', 'dat_alass', 'string');
  return out as Partial<import('./types.js').TeradataTable>;
}

/** Dedup key for TeradataTable: stable identity across vendor pagination quirks. */
export function dedupKeyForTeradataTable(row: Partial<import('./types.js').TeradataTable>): string {
  return [row.tableId].map((part) => String(part ?? '')).join('|');
}

/** Diff two TeradataTable states field by field. */
export function diffTeradataTable(entityId: string, before: Partial<import('./types.js').TeradataTable>, after: Partial<import('./types.js').TeradataTable>): TeradataTableDiff {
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
export function transformTeradataTableBatch(rows: readonly RawTeradataTableRow[]): Array<Partial<import('./types.js').TeradataTable>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').TeradataTable>> = [];
  for (const raw of rows) {
    const transformed = transformTeradataTable(raw);
    const key = dedupKeyForTeradataTable(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for WorkloadRule (wire format before transform). */
export interface RawWorkloadRuleRow {
  [field: string]: unknown;
}

/** Normalized diff between two WorkloadRule states. */
export interface WorkloadRuleDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw teradata wire row into a typed WorkloadRule. */
export function transformWorkloadRule(raw: RawWorkloadRuleRow): Partial<import('./types.js').WorkloadRule> {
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
  assign('ruleId', 'rul_ed', 'string');
  assign('workload', 'workload', 'string');
  assign('throttle', 'throttle', 'string');
  assign('priority', 'priority', 'string');
  assign('queriesDelayed', 'querie_selayed', 'number');
  return out as Partial<import('./types.js').WorkloadRule>;
}

/** Dedup key for WorkloadRule: stable identity across vendor pagination quirks. */
export function dedupKeyForWorkloadRule(row: Partial<import('./types.js').WorkloadRule>): string {
  return [row.ruleId].map((part) => String(part ?? '')).join('|');
}

/** Diff two WorkloadRule states field by field. */
export function diffWorkloadRule(entityId: string, before: Partial<import('./types.js').WorkloadRule>, after: Partial<import('./types.js').WorkloadRule>): WorkloadRuleDiff {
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
export function transformWorkloadRuleBatch(rows: readonly RawWorkloadRuleRow[]): Array<Partial<import('./types.js').WorkloadRule>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').WorkloadRule>> = [];
  for (const raw of rows) {
    const transformed = transformWorkloadRule(raw);
    const key = dedupKeyForWorkloadRule(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

