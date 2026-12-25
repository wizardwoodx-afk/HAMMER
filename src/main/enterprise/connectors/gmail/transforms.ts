/**
 * SelfImpulse Enterprise Agent Platform — Connector: gmail
 * src/connectors/gmail/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Message (wire format before transform). */
export interface RawMessageRow {
  [field: string]: unknown;
}

/** Normalized diff between two Message states. */
export interface MessageDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw gmail wire row into a typed Message. */
export function transformMessage(raw: RawMessageRow): Partial<import('./types.js').Message> {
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
  assign('messageId', 'messag_ed', 'string');
  assign('threadId', 'threa_dd', 'string');
  assign('from', 'from', 'string');
  assign('to', 'to', 'string');
  assign('subject', 'subject', 'string');
  assign('snippet', 'snippet', 'string');
  assign('labels', 'labels', 'string');
  assign('date', 'date', 'string');
  return out as Partial<import('./types.js').Message>;
}

/** Dedup key for Message: stable identity across vendor pagination quirks. */
export function dedupKeyForMessage(row: Partial<import('./types.js').Message>): string {
  return [row.messageId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Message states field by field. */
export function diffMessage(entityId: string, before: Partial<import('./types.js').Message>, after: Partial<import('./types.js').Message>): MessageDiff {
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
export function transformMessageBatch(rows: readonly RawMessageRow[]): Array<Partial<import('./types.js').Message>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Message>> = [];
  for (const raw of rows) {
    const transformed = transformMessage(raw);
    const key = dedupKeyForMessage(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Draft (wire format before transform). */
export interface RawDraftRow {
  [field: string]: unknown;
}

/** Normalized diff between two Draft states. */
export interface DraftDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw gmail wire row into a typed Draft. */
export function transformDraft(raw: RawDraftRow): Partial<import('./types.js').Draft> {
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
  assign('draftId', 'draf_td', 'string');
  assign('threadId', 'threa_dd', 'string');
  assign('body', 'body', 'string');
  assign('pendingApproval', 'pendin_gpproval', 'boolean');
  return out as Partial<import('./types.js').Draft>;
}

/** Dedup key for Draft: stable identity across vendor pagination quirks. */
export function dedupKeyForDraft(row: Partial<import('./types.js').Draft>): string {
  return [row.draftId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Draft states field by field. */
export function diffDraft(entityId: string, before: Partial<import('./types.js').Draft>, after: Partial<import('./types.js').Draft>): DraftDiff {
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
export function transformDraftBatch(rows: readonly RawDraftRow[]): Array<Partial<import('./types.js').Draft>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Draft>> = [];
  for (const raw of rows) {
    const transformed = transformDraft(raw);
    const key = dedupKeyForDraft(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

