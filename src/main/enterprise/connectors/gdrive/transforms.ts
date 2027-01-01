/**
 * SelfImpulse Enterprise Agent Platform — Connector: gdrive
 * src/connectors/gdrive/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for File (wire format before transform). */
export interface RawFileRow {
  [field: string]: unknown;
}

/** Normalized diff between two File states. */
export interface FileDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw gdrive wire row into a typed File. */
export function transformFile(raw: RawFileRow): Partial<import('./types.js').File> {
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
  assign('fileId', 'fil_ed', 'string');
  assign('name', 'name', 'string');
  assign('mimeType', 'mim_eype', 'string');
  assign('owners', 'owners', 'string');
  assign('modifiedTime', 'modifie_dime', 'string');
  assign('sizeBytes', 'siz_eytes', 'number');
  assign('sharingScope', 'sharin_gcope', 'string');
  return out as Partial<import('./types.js').File>;
}

/** Dedup key for File: stable identity across vendor pagination quirks. */
export function dedupKeyForFile(row: Partial<import('./types.js').File>): string {
  return [row.fileId].map((part) => String(part ?? '')).join('|');
}

/** Diff two File states field by field. */
export function diffFile(entityId: string, before: Partial<import('./types.js').File>, after: Partial<import('./types.js').File>): FileDiff {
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
export function transformFileBatch(rows: readonly RawFileRow[]): Array<Partial<import('./types.js').File>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').File>> = [];
  for (const raw of rows) {
    const transformed = transformFile(raw);
    const key = dedupKeyForFile(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Folder (wire format before transform). */
export interface RawFolderRow {
  [field: string]: unknown;
}

/** Normalized diff between two Folder states. */
export interface FolderDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw gdrive wire row into a typed Folder. */
export function transformFolder(raw: RawFolderRow): Partial<import('./types.js').Folder> {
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
  assign('folderId', 'folde_rd', 'string');
  assign('name', 'name', 'string');
  assign('fileCount', 'fil_eount', 'number');
  assign('aclEntries', 'ac_lntries', 'string');
  assign('sensitivity', 'sensitivity', 'string');
  return out as Partial<import('./types.js').Folder>;
}

/** Dedup key for Folder: stable identity across vendor pagination quirks. */
export function dedupKeyForFolder(row: Partial<import('./types.js').Folder>): string {
  return [row.folderId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Folder states field by field. */
export function diffFolder(entityId: string, before: Partial<import('./types.js').Folder>, after: Partial<import('./types.js').Folder>): FolderDiff {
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
export function transformFolderBatch(rows: readonly RawFolderRow[]): Array<Partial<import('./types.js').Folder>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Folder>> = [];
  for (const raw of rows) {
    const transformed = transformFolder(raw);
    const key = dedupKeyForFolder(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

