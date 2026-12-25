/**
 * SelfImpulse Enterprise Agent Platform — Connector: redpanda
 * src/connectors/redpanda/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for RedpandaTopic (wire format before transform). */
export interface RawRedpandaTopicRow {
  [field: string]: unknown;
}

/** Normalized diff between two RedpandaTopic states. */
export interface RedpandaTopicDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw redpanda wire row into a typed RedpandaTopic. */
export function transformRedpandaTopic(raw: RawRedpandaTopicRow): Partial<import('./types.js').RedpandaTopic> {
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
  assign('topicId', 'topi_cd', 'string');
  assign('partitions', 'partitions', 'number');
  assign('compaction', 'compaction', 'boolean');
  assign('bytesInPerSec', 'byte_s_ne_rec', 'number');
  assign('tieredStorage', 'tiere_dtorage', 'boolean');
  return out as Partial<import('./types.js').RedpandaTopic>;
}

/** Dedup key for RedpandaTopic: stable identity across vendor pagination quirks. */
export function dedupKeyForRedpandaTopic(row: Partial<import('./types.js').RedpandaTopic>): string {
  return [row.topicId].map((part) => String(part ?? '')).join('|');
}

/** Diff two RedpandaTopic states field by field. */
export function diffRedpandaTopic(entityId: string, before: Partial<import('./types.js').RedpandaTopic>, after: Partial<import('./types.js').RedpandaTopic>): RedpandaTopicDiff {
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
export function transformRedpandaTopicBatch(rows: readonly RawRedpandaTopicRow[]): Array<Partial<import('./types.js').RedpandaTopic>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').RedpandaTopic>> = [];
  for (const raw of rows) {
    const transformed = transformRedpandaTopic(raw);
    const key = dedupKeyForRedpandaTopic(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Broker (wire format before transform). */
export interface RawBrokerRow {
  [field: string]: unknown;
}

/** Normalized diff between two Broker states. */
export interface BrokerDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw redpanda wire row into a typed Broker. */
export function transformBroker(raw: RawBrokerRow): Partial<import('./types.js').Broker> {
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
  assign('brokerId', 'broke_rd', 'string');
  assign('rack', 'rack', 'string');
  assign('diskUsedPct', 'dis_kse_dct', 'number');
  assign('leaders', 'leaders', 'number');
  assign('uptimeSec', 'uptim_eec', 'number');
  return out as Partial<import('./types.js').Broker>;
}

/** Dedup key for Broker: stable identity across vendor pagination quirks. */
export function dedupKeyForBroker(row: Partial<import('./types.js').Broker>): string {
  return [row.brokerId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Broker states field by field. */
export function diffBroker(entityId: string, before: Partial<import('./types.js').Broker>, after: Partial<import('./types.js').Broker>): BrokerDiff {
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
export function transformBrokerBatch(rows: readonly RawBrokerRow[]): Array<Partial<import('./types.js').Broker>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Broker>> = [];
  for (const raw of rows) {
    const transformed = transformBroker(raw);
    const key = dedupKeyForBroker(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

