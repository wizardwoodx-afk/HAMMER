/**
 * SelfImpulse Enterprise Agent Platform — Connector: informatica
 * src/connectors/informatica/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for IntegrationTask (wire format before transform). */
export interface RawIntegrationTaskRow {
  [field: string]: unknown;
}

/** Normalized diff between two IntegrationTask states. */
export interface IntegrationTaskDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw informatica wire row into a typed IntegrationTask. */
export function transformIntegrationTask(raw: RawIntegrationTaskRow): Partial<import('./types.js').IntegrationTask> {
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
  assign('taskId', 'tas_kd', 'string');
  assign('name', 'name', 'string');
  assign('type', 'type', 'string');
  assign('lastRunStatus', 'las_tu_ntatus', 'string');
  assign('rowsProcessed', 'row_srocessed', 'number');
  assign('durationMs', 'duratio_ns', 'number');
  assign('qualityScore', 'qualit_ycore', 'number');
  return out as Partial<import('./types.js').IntegrationTask>;
}

/** Dedup key for IntegrationTask: stable identity across vendor pagination quirks. */
export function dedupKeyForIntegrationTask(row: Partial<import('./types.js').IntegrationTask>): string {
  return [row.taskId].map((part) => String(part ?? '')).join('|');
}

/** Diff two IntegrationTask states field by field. */
export function diffIntegrationTask(entityId: string, before: Partial<import('./types.js').IntegrationTask>, after: Partial<import('./types.js').IntegrationTask>): IntegrationTaskDiff {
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
export function transformIntegrationTaskBatch(rows: readonly RawIntegrationTaskRow[]): Array<Partial<import('./types.js').IntegrationTask>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').IntegrationTask>> = [];
  for (const raw of rows) {
    const transformed = transformIntegrationTask(raw);
    const key = dedupKeyForIntegrationTask(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for DataQualityRule (wire format before transform). */
export interface RawDataQualityRuleRow {
  [field: string]: unknown;
}

/** Normalized diff between two DataQualityRule states. */
export interface DataQualityRuleDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw informatica wire row into a typed DataQualityRule. */
export function transformDataQualityRule(raw: RawDataQualityRuleRow): Partial<import('./types.js').DataQualityRule> {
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
  assign('column', 'column', 'string');
  assign('ruleType', 'rul_eype', 'string');
  assign('violations', 'violations', 'number');
  assign('lastEvaluated', 'las_tvaluated', 'string');
  return out as Partial<import('./types.js').DataQualityRule>;
}

/** Dedup key for DataQualityRule: stable identity across vendor pagination quirks. */
export function dedupKeyForDataQualityRule(row: Partial<import('./types.js').DataQualityRule>): string {
  return [row.ruleId].map((part) => String(part ?? '')).join('|');
}

/** Diff two DataQualityRule states field by field. */
export function diffDataQualityRule(entityId: string, before: Partial<import('./types.js').DataQualityRule>, after: Partial<import('./types.js').DataQualityRule>): DataQualityRuleDiff {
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
export function transformDataQualityRuleBatch(rows: readonly RawDataQualityRuleRow[]): Array<Partial<import('./types.js').DataQualityRule>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').DataQualityRule>> = [];
  for (const raw of rows) {
    const transformed = transformDataQualityRule(raw);
    const key = dedupKeyForDataQualityRule(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

