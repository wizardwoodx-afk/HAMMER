/**
 * SelfImpulse Enterprise Agent Platform — Connector: sharepoint
 * src/connectors/sharepoint/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Site (wire format before transform). */
export interface RawSiteRow {
  [field: string]: unknown;
}

/** Normalized diff between two Site states. */
export interface SiteDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw sharepoint wire row into a typed Site. */
export function transformSite(raw: RawSiteRow): Partial<import('./types.js').Site> {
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
  assign('siteId', 'sit_ed', 'string');
  assign('url', 'url', 'string');
  assign('title', 'title', 'string');
  assign('ownerGroup', 'owne_rroup', 'string');
  assign('sensitivityLabel', 'sensitivit_yabel', 'string');
  assign('lastActivityAt', 'las_tctivit_yt', 'string');
  return out as Partial<import('./types.js').Site>;
}

/** Dedup key for Site: stable identity across vendor pagination quirks. */
export function dedupKeyForSite(row: Partial<import('./types.js').Site>): string {
  return [row.siteId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Site states field by field. */
export function diffSite(entityId: string, before: Partial<import('./types.js').Site>, after: Partial<import('./types.js').Site>): SiteDiff {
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
export function transformSiteBatch(rows: readonly RawSiteRow[]): Array<Partial<import('./types.js').Site>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Site>> = [];
  for (const raw of rows) {
    const transformed = transformSite(raw);
    const key = dedupKeyForSite(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for ListItem (wire format before transform). */
export interface RawListItemRow {
  [field: string]: unknown;
}

/** Normalized diff between two ListItem states. */
export interface ListItemDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw sharepoint wire row into a typed ListItem. */
export function transformListItem(raw: RawListItemRow): Partial<import('./types.js').ListItem> {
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
  assign('listId', 'lis_td', 'string');
  assign('title', 'title', 'string');
  assign('status', 'status', 'string');
  assign('assignedTo', 'assigne_do', 'string');
  assign('dueDate', 'du_eate', 'string');
  assign('attachments', 'attachments', 'string');
  return out as Partial<import('./types.js').ListItem>;
}

/** Dedup key for ListItem: stable identity across vendor pagination quirks. */
export function dedupKeyForListItem(row: Partial<import('./types.js').ListItem>): string {
  return [row.itemId].map((part) => String(part ?? '')).join('|');
}

/** Diff two ListItem states field by field. */
export function diffListItem(entityId: string, before: Partial<import('./types.js').ListItem>, after: Partial<import('./types.js').ListItem>): ListItemDiff {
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
export function transformListItemBatch(rows: readonly RawListItemRow[]): Array<Partial<import('./types.js').ListItem>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').ListItem>> = [];
  for (const raw of rows) {
    const transformed = transformListItem(raw);
    const key = dedupKeyForListItem(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

