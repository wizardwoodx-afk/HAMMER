/**
 * SelfImpulse Enterprise Agent Platform — Connector: truefoundry
 * src/connectors/truefoundry/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for AgentService (wire format before transform). */
export interface RawAgentServiceRow {
  [field: string]: unknown;
}

/** Normalized diff between two AgentService states. */
export interface AgentServiceDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw truefoundry wire row into a typed AgentService. */
export function transformAgentService(raw: RawAgentServiceRow): Partial<import('./types.js').AgentService> {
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
  assign('serviceId', 'servic_ed', 'string');
  assign('name', 'name', 'string');
  assign('toolSources', 'too_lources', 'string');
  assign('authnMode', 'auth_node', 'string');
  assign('allowedTenants', 'allowe_denants', 'string');
  assign('quota', 'quota', 'string');
  return out as Partial<import('./types.js').AgentService>;
}

/** Dedup key for AgentService: stable identity across vendor pagination quirks. */
export function dedupKeyForAgentService(row: Partial<import('./types.js').AgentService>): string {
  return [row.serviceId].map((part) => String(part ?? '')).join('|');
}

/** Diff two AgentService states field by field. */
export function diffAgentService(entityId: string, before: Partial<import('./types.js').AgentService>, after: Partial<import('./types.js').AgentService>): AgentServiceDiff {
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
export function transformAgentServiceBatch(rows: readonly RawAgentServiceRow[]): Array<Partial<import('./types.js').AgentService>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').AgentService>> = [];
  for (const raw of rows) {
    const transformed = transformAgentService(raw);
    const key = dedupKeyForAgentService(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for RouteMetric (wire format before transform). */
export interface RawRouteMetricRow {
  [field: string]: unknown;
}

/** Normalized diff between two RouteMetric states. */
export interface RouteMetricDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw truefoundry wire row into a typed RouteMetric. */
export function transformRouteMetric(raw: RawRouteMetricRow): Partial<import('./types.js').RouteMetric> {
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
  assign('metricId', 'metri_cd', 'string');
  assign('toolId', 'too_ld', 'string');
  assign('p95LatencyMs', 'p95latenc_ys', 'number');
  assign('errorRate', 'erro_rate', 'number');
  assign('dailyCalls', 'dail_yalls', 'number');
  return out as Partial<import('./types.js').RouteMetric>;
}

/** Dedup key for RouteMetric: stable identity across vendor pagination quirks. */
export function dedupKeyForRouteMetric(row: Partial<import('./types.js').RouteMetric>): string {
  return [row.metricId].map((part) => String(part ?? '')).join('|');
}

/** Diff two RouteMetric states field by field. */
export function diffRouteMetric(entityId: string, before: Partial<import('./types.js').RouteMetric>, after: Partial<import('./types.js').RouteMetric>): RouteMetricDiff {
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
export function transformRouteMetricBatch(rows: readonly RawRouteMetricRow[]): Array<Partial<import('./types.js').RouteMetric>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').RouteMetric>> = [];
  for (const raw of rows) {
    const transformed = transformRouteMetric(raw);
    const key = dedupKeyForRouteMetric(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

