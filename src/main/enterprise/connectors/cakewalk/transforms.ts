/**
 * SelfImpulse Enterprise Agent Platform — Connector: cakewalk
 * src/connectors/cakewalk/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for AgentPolicy (wire format before transform). */
export interface RawAgentPolicyRow {
  [field: string]: unknown;
}

/** Normalized diff between two AgentPolicy states. */
export interface AgentPolicyDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw cakewalk wire row into a typed AgentPolicy. */
export function transformAgentPolicy(raw: RawAgentPolicyRow): Partial<import('./types.js').AgentPolicy> {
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
  assign('agentName', 'agen_tame', 'string');
  assign('allowedActions', 'allowe_dctions', 'string');
  assign('deniedActions', 'denie_dctions', 'string');
  assign('anomalyAlerts', 'anomal_ylerts', 'number');
  assign('active', 'active', 'boolean');
  return out as Partial<import('./types.js').AgentPolicy>;
}

/** Dedup key for AgentPolicy: stable identity across vendor pagination quirks. */
export function dedupKeyForAgentPolicy(row: Partial<import('./types.js').AgentPolicy>): string {
  return [row.policyId].map((part) => String(part ?? '')).join('|');
}

/** Diff two AgentPolicy states field by field. */
export function diffAgentPolicy(entityId: string, before: Partial<import('./types.js').AgentPolicy>, after: Partial<import('./types.js').AgentPolicy>): AgentPolicyDiff {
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
export function transformAgentPolicyBatch(rows: readonly RawAgentPolicyRow[]): Array<Partial<import('./types.js').AgentPolicy>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').AgentPolicy>> = [];
  for (const raw of rows) {
    const transformed = transformAgentPolicy(raw);
    const key = dedupKeyForAgentPolicy(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for AccessEvent (wire format before transform). */
export interface RawAccessEventRow {
  [field: string]: unknown;
}

/** Normalized diff between two AccessEvent states. */
export interface AccessEventDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw cakewalk wire row into a typed AccessEvent. */
export function transformAccessEvent(raw: RawAccessEventRow): Partial<import('./types.js').AccessEvent> {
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
  assign('agentName', 'agen_tame', 'string');
  assign('action', 'action', 'string');
  assign('decision', 'decision', 'string');
  assign('timestamp', 'timestamp', 'string');
  assign('riskScore', 'ris_kcore', 'number');
  return out as Partial<import('./types.js').AccessEvent>;
}

/** Dedup key for AccessEvent: stable identity across vendor pagination quirks. */
export function dedupKeyForAccessEvent(row: Partial<import('./types.js').AccessEvent>): string {
  return [row.eventId].map((part) => String(part ?? '')).join('|');
}

/** Diff two AccessEvent states field by field. */
export function diffAccessEvent(entityId: string, before: Partial<import('./types.js').AccessEvent>, after: Partial<import('./types.js').AccessEvent>): AccessEventDiff {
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
export function transformAccessEventBatch(rows: readonly RawAccessEventRow[]): Array<Partial<import('./types.js').AccessEvent>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').AccessEvent>> = [];
  for (const raw of rows) {
    const transformed = transformAccessEvent(raw);
    const key = dedupKeyForAccessEvent(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

