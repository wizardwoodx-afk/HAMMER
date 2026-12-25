/**
 * SelfImpulse Enterprise Agent Platform — Connector: lunarMcpx
 * src/connectors/lunarMcpx/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for TrafficPolicy (wire format before transform). */
export interface RawTrafficPolicyRow {
  [field: string]: unknown;
}

/** Normalized diff between two TrafficPolicy states. */
export interface TrafficPolicyDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw lunarMcpx wire row into a typed TrafficPolicy. */
export function transformTrafficPolicy(raw: RawTrafficPolicyRow): Partial<import('./types.js').TrafficPolicy> {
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
  assign('policyId', 'polic_yd', 'string');
  assign('toolPattern', 'too_lattern', 'string');
  assign('quotaPerDay', 'quot_ae_ray', 'number');
  assign('burst', 'burst', 'number');
  assign('abuseDetection', 'abus_eetection', 'boolean');
  return out as Partial<import('./types.js').TrafficPolicy>;
}

/** Dedup key for TrafficPolicy: stable identity across vendor pagination quirks. */
export function dedupKeyForTrafficPolicy(row: Partial<import('./types.js').TrafficPolicy>): string {
  return [row.policyId].map((part) => String(part ?? '')).join('|');
}

/** Diff two TrafficPolicy states field by field. */
export function diffTrafficPolicy(entityId: string, before: Partial<import('./types.js').TrafficPolicy>, after: Partial<import('./types.js').TrafficPolicy>): TrafficPolicyDiff {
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
export function transformTrafficPolicyBatch(rows: readonly RawTrafficPolicyRow[]): Array<Partial<import('./types.js').TrafficPolicy>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').TrafficPolicy>> = [];
  for (const raw of rows) {
    const transformed = transformTrafficPolicy(raw);
    const key = dedupKeyForTrafficPolicy(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for AbuseSignal (wire format before transform). */
export interface RawAbuseSignalRow {
  [field: string]: unknown;
}

/** Normalized diff between two AbuseSignal states. */
export interface AbuseSignalDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw lunarMcpx wire row into a typed AbuseSignal. */
export function transformAbuseSignal(raw: RawAbuseSignalRow): Partial<import('./types.js').AbuseSignal> {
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
  assign('signalId', 'signa_ld', 'string');
  assign('agentId', 'agen_td', 'string');
  assign('pattern', 'pattern', 'string');
  assign('firstSeen', 'firs_teen', 'string');
  assign('occurrences', 'occurrences', 'number');
  return out as Partial<import('./types.js').AbuseSignal>;
}

/** Dedup key for AbuseSignal: stable identity across vendor pagination quirks. */
export function dedupKeyForAbuseSignal(row: Partial<import('./types.js').AbuseSignal>): string {
  return [row.signalId].map((part) => String(part ?? '')).join('|');
}

/** Diff two AbuseSignal states field by field. */
export function diffAbuseSignal(entityId: string, before: Partial<import('./types.js').AbuseSignal>, after: Partial<import('./types.js').AbuseSignal>): AbuseSignalDiff {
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
export function transformAbuseSignalBatch(rows: readonly RawAbuseSignalRow[]): Array<Partial<import('./types.js').AbuseSignal>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').AbuseSignal>> = [];
  for (const raw of rows) {
    const transformed = transformAbuseSignal(raw);
    const key = dedupKeyForAbuseSignal(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

