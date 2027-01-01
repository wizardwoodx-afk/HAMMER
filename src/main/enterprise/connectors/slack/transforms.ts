/**
 * SelfImpulse Enterprise Agent Platform — Connector: slack
 * src/connectors/slack/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Channel (wire format before transform). */
export interface RawChannelRow {
  [field: string]: unknown;
}

/** Normalized diff between two Channel states. */
export interface ChannelDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw slack wire row into a typed Channel. */
export function transformChannel(raw: RawChannelRow): Partial<import('./types.js').Channel> {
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
  assign('channelId', 'channe_ld', 'string');
  assign('name', 'name', 'string');
  assign('isPrivate', 'i_srivate', 'boolean');
  assign('memberCount', 'membe_rount', 'number');
  assign('purpose', 'purpose', 'string');
  assign('archived', 'archived', 'boolean');
  return out as Partial<import('./types.js').Channel>;
}

/** Dedup key for Channel: stable identity across vendor pagination quirks. */
export function dedupKeyForChannel(row: Partial<import('./types.js').Channel>): string {
  return [row.channelId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Channel states field by field. */
export function diffChannel(entityId: string, before: Partial<import('./types.js').Channel>, after: Partial<import('./types.js').Channel>): ChannelDiff {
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
export function transformChannelBatch(rows: readonly RawChannelRow[]): Array<Partial<import('./types.js').Channel>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Channel>> = [];
  for (const raw of rows) {
    const transformed = transformChannel(raw);
    const key = dedupKeyForChannel(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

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

/** Transform a raw slack wire row into a typed Message. */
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
  assign('channelId', 'channe_ld', 'string');
  assign('userId', 'use_rd', 'string');
  assign('text', 'text', 'string');
  assign('threadTs', 'threa_ds', 'string');
  assign('reactions', 'reactions', 'string');
  assign('hasFile', 'ha_sile', 'boolean');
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

