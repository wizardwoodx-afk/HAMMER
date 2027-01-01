/**
 * SelfImpulse Enterprise Agent Platform — Connector: mongodb
 * src/connectors/mongodb/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Collection (wire format before transform). */
export interface RawCollectionRow {
  [field: string]: unknown;
}

/** Normalized diff between two Collection states. */
export interface CollectionDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw mongodb wire row into a typed Collection. */
export function transformCollection(raw: RawCollectionRow): Partial<import('./types.js').Collection> {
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
  assign('collectionId', 'collectio_nd', 'string');
  assign('documentCount', 'documen_tount', 'number');
  assign('avgSizeBytes', 'av_giz_eytes', 'number');
  assign('indexes', 'indexes', 'string');
  assign('sharded', 'sharded', 'boolean');
  assign('sensitivity', 'sensitivity', 'string');
  return out as Partial<import('./types.js').Collection>;
}

/** Dedup key for Collection: stable identity across vendor pagination quirks. */
export function dedupKeyForCollection(row: Partial<import('./types.js').Collection>): string {
  return [row.collectionId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Collection states field by field. */
export function diffCollection(entityId: string, before: Partial<import('./types.js').Collection>, after: Partial<import('./types.js').Collection>): CollectionDiff {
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
export function transformCollectionBatch(rows: readonly RawCollectionRow[]): Array<Partial<import('./types.js').Collection>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Collection>> = [];
  for (const raw of rows) {
    const transformed = transformCollection(raw);
    const key = dedupKeyForCollection(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Document (wire format before transform). */
export interface RawDocumentRow {
  [field: string]: unknown;
}

/** Normalized diff between two Document states. */
export interface DocumentDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw mongodb wire row into a typed Document. */
export function transformDocument(raw: RawDocumentRow): Partial<import('./types.js').Document> {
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
  assign('documentId', 'documen_td', 'string');
  assign('collection', 'collection', 'string');
  assign('fields', 'fields', 'string');
  assign('version', 'version', 'number');
  assign('lastModified', 'las_todified', 'string');
  return out as Partial<import('./types.js').Document>;
}

/** Dedup key for Document: stable identity across vendor pagination quirks. */
export function dedupKeyForDocument(row: Partial<import('./types.js').Document>): string {
  return [row.documentId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Document states field by field. */
export function diffDocument(entityId: string, before: Partial<import('./types.js').Document>, after: Partial<import('./types.js').Document>): DocumentDiff {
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
export function transformDocumentBatch(rows: readonly RawDocumentRow[]): Array<Partial<import('./types.js').Document>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Document>> = [];
  for (const raw of rows) {
    const transformed = transformDocument(raw);
    const key = dedupKeyForDocument(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

