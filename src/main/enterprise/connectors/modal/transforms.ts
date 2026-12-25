/**
 * SelfImpulse Enterprise Agent Platform — Connector: modal
 * src/connectors/modal/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for ModalSandbox (wire format before transform). */
export interface RawModalSandboxRow {
  [field: string]: unknown;
}

/** Normalized diff between two ModalSandbox states. */
export interface ModalSandboxDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw modal wire row into a typed ModalSandbox. */
export function transformModalSandbox(raw: RawModalSandboxRow): Partial<import('./types.js').ModalSandbox> {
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
  assign('sandboxId', 'sandbo_xd', 'string');
  assign('image', 'image', 'string');
  assign('coldStartMs', 'col_dtar_ts', 'number');
  assign('cpuLimit', 'cp_uimit', 'number');
  assign('memoryMb', 'memor_yb', 'number');
  assign('networkPolicy', 'networ_kolicy', 'string');
  assign('snapshots', 'snapshots', 'number');
  return out as Partial<import('./types.js').ModalSandbox>;
}

/** Dedup key for ModalSandbox: stable identity across vendor pagination quirks. */
export function dedupKeyForModalSandbox(row: Partial<import('./types.js').ModalSandbox>): string {
  return [row.sandboxId].map((part) => String(part ?? '')).join('|');
}

/** Diff two ModalSandbox states field by field. */
export function diffModalSandbox(entityId: string, before: Partial<import('./types.js').ModalSandbox>, after: Partial<import('./types.js').ModalSandbox>): ModalSandboxDiff {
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
export function transformModalSandboxBatch(rows: readonly RawModalSandboxRow[]): Array<Partial<import('./types.js').ModalSandbox>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').ModalSandbox>> = [];
  for (const raw of rows) {
    const transformed = transformModalSandbox(raw);
    const key = dedupKeyForModalSandbox(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Execution (wire format before transform). */
export interface RawExecutionRow {
  [field: string]: unknown;
}

/** Normalized diff between two Execution states. */
export interface ExecutionDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw modal wire row into a typed Execution. */
export function transformExecution(raw: RawExecutionRow): Partial<import('./types.js').Execution> {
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
  assign('executionId', 'executio_nd', 'string');
  assign('sandboxId', 'sandbo_xd', 'string');
  assign('codeDigest', 'cod_eigest', 'string');
  assign('exitCode', 'exi_tode', 'number');
  assign('durationMs', 'duratio_ns', 'number');
  assign('billedUsd', 'bille_dsd', 'number');
  return out as Partial<import('./types.js').Execution>;
}

/** Dedup key for Execution: stable identity across vendor pagination quirks. */
export function dedupKeyForExecution(row: Partial<import('./types.js').Execution>): string {
  return [row.executionId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Execution states field by field. */
export function diffExecution(entityId: string, before: Partial<import('./types.js').Execution>, after: Partial<import('./types.js').Execution>): ExecutionDiff {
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
export function transformExecutionBatch(rows: readonly RawExecutionRow[]): Array<Partial<import('./types.js').Execution>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Execution>> = [];
  for (const raw of rows) {
    const transformed = transformExecution(raw);
    const key = dedupKeyForExecution(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

