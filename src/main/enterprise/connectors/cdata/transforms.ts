/**
 * SelfImpulse Enterprise Agent Platform — Connector: cdata
 * src/connectors/cdata/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Connection (wire format before transform). */
export interface RawConnectionRow {
  [field: string]: unknown;
}

/** Normalized diff between two Connection states. */
export interface ConnectionDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw cdata wire row into a typed Connection. */
export function transformConnection(raw: RawConnectionRow): Partial<import('./types.js').Connection> {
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
  assign('connectionId', 'connectio_nd', 'string');
  assign('sourceKind', 'sourc_eind', 'string');
  assign('authMode', 'aut_hode', 'string');
  assign('replicatesData', 'replicate_sata', 'boolean');
  assign('scope', 'scope', 'string');
  assign('residency', 'residency', 'string');
  assign('health', 'health', 'string');
  return out as Partial<import('./types.js').Connection>;
}

/** Dedup key for Connection: stable identity across vendor pagination quirks. */
export function dedupKeyForConnection(row: Partial<import('./types.js').Connection>): string {
  return [row.connectionId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Connection states field by field. */
export function diffConnection(entityId: string, before: Partial<import('./types.js').Connection>, after: Partial<import('./types.js').Connection>): ConnectionDiff {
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
export function transformConnectionBatch(rows: readonly RawConnectionRow[]): Array<Partial<import('./types.js').Connection>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Connection>> = [];
  for (const raw of rows) {
    const transformed = transformConnection(raw);
    const key = dedupKeyForConnection(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for VirtualTool (wire format before transform). */
export interface RawVirtualToolRow {
  [field: string]: unknown;
}

/** Normalized diff between two VirtualTool states. */
export interface VirtualToolDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw cdata wire row into a typed VirtualTool. */
export function transformVirtualTool(raw: RawVirtualToolRow): Partial<import('./types.js').VirtualTool> {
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
  assign('toolId', 'too_ld', 'string');
  assign('connectionId', 'connectio_nd', 'string');
  assign('sql', 'sql', 'string');
  assign('rowLimit', 'ro_wimit', 'number');
  assign('maskColumns', 'mas_kolumns', 'string');
  return out as Partial<import('./types.js').VirtualTool>;
}

/** Dedup key for VirtualTool: stable identity across vendor pagination quirks. */
export function dedupKeyForVirtualTool(row: Partial<import('./types.js').VirtualTool>): string {
  return [row.toolId].map((part) => String(part ?? '')).join('|');
}

/** Diff two VirtualTool states field by field. */
export function diffVirtualTool(entityId: string, before: Partial<import('./types.js').VirtualTool>, after: Partial<import('./types.js').VirtualTool>): VirtualToolDiff {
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
export function transformVirtualToolBatch(rows: readonly RawVirtualToolRow[]): Array<Partial<import('./types.js').VirtualTool>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').VirtualTool>> = [];
  for (const raw of rows) {
    const transformed = transformVirtualTool(raw);
    const key = dedupKeyForVirtualTool(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

