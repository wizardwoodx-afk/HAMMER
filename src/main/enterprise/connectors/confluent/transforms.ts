/**
 * SelfImpulse Enterprise Agent Platform — Connector: confluent
 * src/connectors/confluent/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Topic (wire format before transform). */
export interface RawTopicRow {
  [field: string]: unknown;
}

/** Normalized diff between two Topic states. */
export interface TopicDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw confluent wire row into a typed Topic. */
export function transformTopic(raw: RawTopicRow): Partial<import('./types.js').Topic> {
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
  assign('replicationFactor', 'replicatio_nactor', 'number');
  assign('retentionMs', 'retentio_ns', 'number');
  assign('inThroughput', 'i_nhroughput', 'number');
  assign('outThroughput', 'ou_throughput', 'number');
  assign('sensitiveSchema', 'sensitiv_echema', 'boolean');
  return out as Partial<import('./types.js').Topic>;
}

/** Dedup key for Topic: stable identity across vendor pagination quirks. */
export function dedupKeyForTopic(row: Partial<import('./types.js').Topic>): string {
  return [row.topicId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Topic states field by field. */
export function diffTopic(entityId: string, before: Partial<import('./types.js').Topic>, after: Partial<import('./types.js').Topic>): TopicDiff {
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
export function transformTopicBatch(rows: readonly RawTopicRow[]): Array<Partial<import('./types.js').Topic>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Topic>> = [];
  for (const raw of rows) {
    const transformed = transformTopic(raw);
    const key = dedupKeyForTopic(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for ConsumerGroup (wire format before transform). */
export interface RawConsumerGroupRow {
  [field: string]: unknown;
}

/** Normalized diff between two ConsumerGroup states. */
export interface ConsumerGroupDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw confluent wire row into a typed ConsumerGroup. */
export function transformConsumerGroup(raw: RawConsumerGroupRow): Partial<import('./types.js').ConsumerGroup> {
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
  assign('groupId', 'grou_pd', 'string');
  assign('members', 'members', 'number');
  assign('lagTotal', 'la_gotal', 'number');
  assign('maxLagPartition', 'ma_xa_gartition', 'string');
  assign('state', 'state', 'string');
  return out as Partial<import('./types.js').ConsumerGroup>;
}

/** Dedup key for ConsumerGroup: stable identity across vendor pagination quirks. */
export function dedupKeyForConsumerGroup(row: Partial<import('./types.js').ConsumerGroup>): string {
  return [row.groupId].map((part) => String(part ?? '')).join('|');
}

/** Diff two ConsumerGroup states field by field. */
export function diffConsumerGroup(entityId: string, before: Partial<import('./types.js').ConsumerGroup>, after: Partial<import('./types.js').ConsumerGroup>): ConsumerGroupDiff {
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
export function transformConsumerGroupBatch(rows: readonly RawConsumerGroupRow[]): Array<Partial<import('./types.js').ConsumerGroup>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').ConsumerGroup>> = [];
  for (const raw of rows) {
    const transformed = transformConsumerGroup(raw);
    const key = dedupKeyForConsumerGroup(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

