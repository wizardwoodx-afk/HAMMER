/**
 * SelfImpulse Enterprise Agent Platform — Connector: bifrost
 * src/connectors/bifrost/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for BifrostRoute (wire format before transform). */
export interface RawBifrostRouteRow {
  [field: string]: unknown;
}

/** Normalized diff between two BifrostRoute states. */
export interface BifrostRouteDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw bifrost wire row into a typed BifrostRoute. */
export function transformBifrostRoute(raw: RawBifrostRouteRow): Partial<import('./types.js').BifrostRoute> {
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
  assign('routeId', 'rout_ed', 'string');
  assign('backend', 'backend', 'string');
  assign('passthroughIdentity', 'passthroug_hdentity', 'boolean');
  assign('rbacProfile', 'rba_crofile', 'string');
  assign('rateLimit', 'rat_eimit', 'number');
  assign('auditStream', 'audi_ttream', 'string');
  return out as Partial<import('./types.js').BifrostRoute>;
}

/** Dedup key for BifrostRoute: stable identity across vendor pagination quirks. */
export function dedupKeyForBifrostRoute(row: Partial<import('./types.js').BifrostRoute>): string {
  return [row.routeId].map((part) => String(part ?? '')).join('|');
}

/** Diff two BifrostRoute states field by field. */
export function diffBifrostRoute(entityId: string, before: Partial<import('./types.js').BifrostRoute>, after: Partial<import('./types.js').BifrostRoute>): BifrostRouteDiff {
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
export function transformBifrostRouteBatch(rows: readonly RawBifrostRouteRow[]): Array<Partial<import('./types.js').BifrostRoute>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').BifrostRoute>> = [];
  for (const raw of rows) {
    const transformed = transformBifrostRoute(raw);
    const key = dedupKeyForBifrostRoute(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for GatewayConfig (wire format before transform). */
export interface RawGatewayConfigRow {
  [field: string]: unknown;
}

/** Normalized diff between two GatewayConfig states. */
export interface GatewayConfigDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw bifrost wire row into a typed GatewayConfig. */
export function transformGatewayConfig(raw: RawGatewayConfigRow): Partial<import('./types.js').GatewayConfig> {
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
  assign('configId', 'confi_gd', 'string');
  assign('maxConcurrent', 'ma_xoncurrent', 'number');
  assign('circuitThreshold', 'circui_threshold', 'number');
  assign('tlsMin', 'tl_sin', 'string');
  assign('fipsMode', 'fip_sode', 'boolean');
  return out as Partial<import('./types.js').GatewayConfig>;
}

/** Dedup key for GatewayConfig: stable identity across vendor pagination quirks. */
export function dedupKeyForGatewayConfig(row: Partial<import('./types.js').GatewayConfig>): string {
  return [row.configId].map((part) => String(part ?? '')).join('|');
}

/** Diff two GatewayConfig states field by field. */
export function diffGatewayConfig(entityId: string, before: Partial<import('./types.js').GatewayConfig>, after: Partial<import('./types.js').GatewayConfig>): GatewayConfigDiff {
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
export function transformGatewayConfigBatch(rows: readonly RawGatewayConfigRow[]): Array<Partial<import('./types.js').GatewayConfig>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').GatewayConfig>> = [];
  for (const raw of rows) {
    const transformed = transformGatewayConfig(raw);
    const key = dedupKeyForGatewayConfig(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

