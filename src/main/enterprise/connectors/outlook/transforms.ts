/**
 * SelfImpulse Enterprise Agent Platform — Connector: outlook
 * src/connectors/outlook/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Mail (wire format before transform). */
export interface RawMailRow {
  [field: string]: unknown;
}

/** Normalized diff between two Mail states. */
export interface MailDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw outlook wire row into a typed Mail. */
export function transformMail(raw: RawMailRow): Partial<import('./types.js').Mail> {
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
  assign('mailId', 'mai_ld', 'string');
  assign('subject', 'subject', 'string');
  assign('sender', 'sender', 'string');
  assign('receivedAt', 'receive_dt', 'string');
  assign('importance', 'importance', 'string');
  assign('categories', 'categories', 'string');
  assign('hasAttachments', 'ha_sttachments', 'boolean');
  return out as Partial<import('./types.js').Mail>;
}

/** Dedup key for Mail: stable identity across vendor pagination quirks. */
export function dedupKeyForMail(row: Partial<import('./types.js').Mail>): string {
  return [row.mailId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Mail states field by field. */
export function diffMail(entityId: string, before: Partial<import('./types.js').Mail>, after: Partial<import('./types.js').Mail>): MailDiff {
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
export function transformMailBatch(rows: readonly RawMailRow[]): Array<Partial<import('./types.js').Mail>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Mail>> = [];
  for (const raw of rows) {
    const transformed = transformMail(raw);
    const key = dedupKeyForMail(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Event (wire format before transform). */
export interface RawEventRow {
  [field: string]: unknown;
}

/** Normalized diff between two Event states. */
export interface EventDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw outlook wire row into a typed Event. */
export function transformEvent(raw: RawEventRow): Partial<import('./types.js').Event> {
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
  assign('eventId', 'even_td', 'string');
  assign('subject', 'subject', 'string');
  assign('start', 'start', 'string');
  assign('end', 'end', 'string');
  assign('attendees', 'attendees', 'string');
  assign('onlineMeetingUrl', 'onlin_eeetin_grl', 'string');
  assign('preparationNotes', 'preparatio_notes', 'string');
  return out as Partial<import('./types.js').Event>;
}

/** Dedup key for Event: stable identity across vendor pagination quirks. */
export function dedupKeyForEvent(row: Partial<import('./types.js').Event>): string {
  return [row.eventId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Event states field by field. */
export function diffEvent(entityId: string, before: Partial<import('./types.js').Event>, after: Partial<import('./types.js').Event>): EventDiff {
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
export function transformEventBatch(rows: readonly RawEventRow[]): Array<Partial<import('./types.js').Event>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Event>> = [];
  for (const raw of rows) {
    const transformed = transformEvent(raw);
    const key = dedupKeyForEvent(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

