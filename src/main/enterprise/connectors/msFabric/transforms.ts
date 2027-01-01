/**
 * SelfImpulse Enterprise Agent Platform — Connector: msFabric
 * src/connectors/msFabric/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Workspace (wire format before transform). */
export interface RawWorkspaceRow {
  [field: string]: unknown;
}

/** Normalized diff between two Workspace states. */
export interface WorkspaceDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw msFabric wire row into a typed Workspace. */
export function transformWorkspace(raw: RawWorkspaceRow): Partial<import('./types.js').Workspace> {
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
  assign('workspaceId', 'workspac_ed', 'string');
  assign('name', 'name', 'string');
  assign('capacityUnits', 'capacit_ynits', 'string');
  assign('domain', 'domain', 'string');
  assign('sensitivityLabel', 'sensitivit_yabel', 'string');
  assign('itemQuota', 'ite_muota', 'number');
  return out as Partial<import('./types.js').Workspace>;
}

/** Dedup key for Workspace: stable identity across vendor pagination quirks. */
export function dedupKeyForWorkspace(row: Partial<import('./types.js').Workspace>): string {
  return [row.workspaceId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Workspace states field by field. */
export function diffWorkspace(entityId: string, before: Partial<import('./types.js').Workspace>, after: Partial<import('./types.js').Workspace>): WorkspaceDiff {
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
export function transformWorkspaceBatch(rows: readonly RawWorkspaceRow[]): Array<Partial<import('./types.js').Workspace>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Workspace>> = [];
  for (const raw of rows) {
    const transformed = transformWorkspace(raw);
    const key = dedupKeyForWorkspace(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for DataItem (wire format before transform). */
export interface RawDataItemRow {
  [field: string]: unknown;
}

/** Normalized diff between two DataItem states. */
export interface DataItemDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw msFabric wire row into a typed DataItem. */
export function transformDataItem(raw: RawDataItemRow): Partial<import('./types.js').DataItem> {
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
  assign('itemId', 'ite_md', 'string');
  assign('type', 'type', 'string');
  assign('workspaceId', 'workspac_ed', 'string');
  assign('endpoint', 'endpoint', 'string');
  assign('lastRefreshed', 'las_tefreshed', 'string');
  return out as Partial<import('./types.js').DataItem>;
}

/** Dedup key for DataItem: stable identity across vendor pagination quirks. */
export function dedupKeyForDataItem(row: Partial<import('./types.js').DataItem>): string {
  return [row.itemId].map((part) => String(part ?? '')).join('|');
}

/** Diff two DataItem states field by field. */
export function diffDataItem(entityId: string, before: Partial<import('./types.js').DataItem>, after: Partial<import('./types.js').DataItem>): DataItemDiff {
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
export function transformDataItemBatch(rows: readonly RawDataItemRow[]): Array<Partial<import('./types.js').DataItem>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').DataItem>> = [];
  for (const raw of rows) {
    const transformed = transformDataItem(raw);
    const key = dedupKeyForDataItem(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

