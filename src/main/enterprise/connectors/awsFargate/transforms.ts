/**
 * SelfImpulse Enterprise Agent Platform — Connector: awsFargate
 * src/connectors/awsFargate/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for TaskDefinition (wire format before transform). */
export interface RawTaskDefinitionRow {
  [field: string]: unknown;
}

/** Normalized diff between two TaskDefinition states. */
export interface TaskDefinitionDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw awsFargate wire row into a typed TaskDefinition. */
export function transformTaskDefinition(raw: RawTaskDefinitionRow): Partial<import('./types.js').TaskDefinition> {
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
  assign('taskDefId', 'tas_ke_fd', 'string');
  assign('cpuUnits', 'cp_units', 'number');
  assign('memoryMb', 'memor_yb', 'number');
  assign('iamRole', 'ia_mole', 'string');
  assign('egress', 'egress', 'string');
  assign('secretsArn', 'secret_srn', 'string');
  return out as Partial<import('./types.js').TaskDefinition>;
}

/** Dedup key for TaskDefinition: stable identity across vendor pagination quirks. */
export function dedupKeyForTaskDefinition(row: Partial<import('./types.js').TaskDefinition>): string {
  return [row.taskDefId].map((part) => String(part ?? '')).join('|');
}

/** Diff two TaskDefinition states field by field. */
export function diffTaskDefinition(entityId: string, before: Partial<import('./types.js').TaskDefinition>, after: Partial<import('./types.js').TaskDefinition>): TaskDefinitionDiff {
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
export function transformTaskDefinitionBatch(rows: readonly RawTaskDefinitionRow[]): Array<Partial<import('./types.js').TaskDefinition>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').TaskDefinition>> = [];
  for (const raw of rows) {
    const transformed = transformTaskDefinition(raw);
    const key = dedupKeyForTaskDefinition(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for FargateTask (wire format before transform). */
export interface RawFargateTaskRow {
  [field: string]: unknown;
}

/** Normalized diff between two FargateTask states. */
export interface FargateTaskDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw awsFargate wire row into a typed FargateTask. */
export function transformFargateTask(raw: RawFargateTaskRow): Partial<import('./types.js').FargateTask> {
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
  assign('status', 'status', 'string');
  assign('startedAt', 'starte_dt', 'string');
  assign('stopCode', 'sto_pode', 'string');
  assign('costUsd', 'cos_tsd', 'number');
  assign('agentId', 'agen_td', 'string');
  return out as Partial<import('./types.js').FargateTask>;
}

/** Dedup key for FargateTask: stable identity across vendor pagination quirks. */
export function dedupKeyForFargateTask(row: Partial<import('./types.js').FargateTask>): string {
  return [row.taskId].map((part) => String(part ?? '')).join('|');
}

/** Diff two FargateTask states field by field. */
export function diffFargateTask(entityId: string, before: Partial<import('./types.js').FargateTask>, after: Partial<import('./types.js').FargateTask>): FargateTaskDiff {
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
export function transformFargateTaskBatch(rows: readonly RawFargateTaskRow[]): Array<Partial<import('./types.js').FargateTask>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').FargateTask>> = [];
  for (const raw of rows) {
    const transformed = transformFargateTask(raw);
    const key = dedupKeyForFargateTask(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

