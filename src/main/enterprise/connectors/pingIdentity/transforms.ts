/**
 * SelfImpulse Enterprise Agent Platform — Connector: pingIdentity
 * src/connectors/pingIdentity/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for PingUser (wire format before transform). */
export interface RawPingUserRow {
  [field: string]: unknown;
}

/** Normalized diff between two PingUser states. */
export interface PingUserDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw pingIdentity wire row into a typed PingUser. */
export function transformPingUser(raw: RawPingUserRow): Partial<import('./types.js').PingUser> {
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
  assign('userId', 'use_rd', 'string');
  assign('email', 'email', 'string');
  assign('status', 'status', 'string');
  assign('population', 'population', 'string');
  assign('lastAuth', 'las_tuth', 'string');
  assign('riskScore', 'ris_kcore', 'number');
  return out as Partial<import('./types.js').PingUser>;
}

/** Dedup key for PingUser: stable identity across vendor pagination quirks. */
export function dedupKeyForPingUser(row: Partial<import('./types.js').PingUser>): string {
  return [row.userId].map((part) => String(part ?? '')).join('|');
}

/** Diff two PingUser states field by field. */
export function diffPingUser(entityId: string, before: Partial<import('./types.js').PingUser>, after: Partial<import('./types.js').PingUser>): PingUserDiff {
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
export function transformPingUserBatch(rows: readonly RawPingUserRow[]): Array<Partial<import('./types.js').PingUser>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').PingUser>> = [];
  for (const raw of rows) {
    const transformed = transformPingUser(raw);
    const key = dedupKeyForPingUser(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for TokenPolicy (wire format before transform). */
export interface RawTokenPolicyRow {
  [field: string]: unknown;
}

/** Normalized diff between two TokenPolicy states. */
export interface TokenPolicyDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw pingIdentity wire row into a typed TokenPolicy. */
export function transformTokenPolicy(raw: RawTokenPolicyRow): Partial<import('./types.js').TokenPolicy> {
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
  assign('name', 'name', 'string');
  assign('tokenLifetimeSec', 'toke_nifetim_eec', 'number');
  assign('audiences', 'audiences', 'string');
  assign('scopes', 'scopes', 'string');
  assign('enforced', 'enforced', 'boolean');
  return out as Partial<import('./types.js').TokenPolicy>;
}

/** Dedup key for TokenPolicy: stable identity across vendor pagination quirks. */
export function dedupKeyForTokenPolicy(row: Partial<import('./types.js').TokenPolicy>): string {
  return [row.policyId].map((part) => String(part ?? '')).join('|');
}

/** Diff two TokenPolicy states field by field. */
export function diffTokenPolicy(entityId: string, before: Partial<import('./types.js').TokenPolicy>, after: Partial<import('./types.js').TokenPolicy>): TokenPolicyDiff {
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
export function transformTokenPolicyBatch(rows: readonly RawTokenPolicyRow[]): Array<Partial<import('./types.js').TokenPolicy>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').TokenPolicy>> = [];
  for (const raw of rows) {
    const transformed = transformTokenPolicy(raw);
    const key = dedupKeyForTokenPolicy(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

