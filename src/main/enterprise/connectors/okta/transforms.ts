/**
 * SelfImpulse Enterprise Agent Platform — Connector: okta
 * src/connectors/okta/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for OktaUser (wire format before transform). */
export interface RawOktaUserRow {
  [field: string]: unknown;
}

/** Normalized diff between two OktaUser states. */
export interface OktaUserDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw okta wire row into a typed OktaUser. */
export function transformOktaUser(raw: RawOktaUserRow): Partial<import('./types.js').OktaUser> {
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
  assign('login', 'login', 'string');
  assign('status', 'status', 'string');
  assign('lastLogin', 'las_togin', 'string');
  assign('mfaEnrolled', 'mf_anrolled', 'boolean');
  assign('manager', 'manager', 'string');
  assign('groups', 'groups', 'string');
  return out as Partial<import('./types.js').OktaUser>;
}

/** Dedup key for OktaUser: stable identity across vendor pagination quirks. */
export function dedupKeyForOktaUser(row: Partial<import('./types.js').OktaUser>): string {
  return [row.userId].map((part) => String(part ?? '')).join('|');
}

/** Diff two OktaUser states field by field. */
export function diffOktaUser(entityId: string, before: Partial<import('./types.js').OktaUser>, after: Partial<import('./types.js').OktaUser>): OktaUserDiff {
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
export function transformOktaUserBatch(rows: readonly RawOktaUserRow[]): Array<Partial<import('./types.js').OktaUser>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').OktaUser>> = [];
  for (const raw of rows) {
    const transformed = transformOktaUser(raw);
    const key = dedupKeyForOktaUser(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for AppAssignment (wire format before transform). */
export interface RawAppAssignmentRow {
  [field: string]: unknown;
}

/** Normalized diff between two AppAssignment states. */
export interface AppAssignmentDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw okta wire row into a typed AppAssignment. */
export function transformAppAssignment(raw: RawAppAssignmentRow): Partial<import('./types.js').AppAssignment> {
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
  assign('assignmentId', 'assignmen_td', 'string');
  assign('appId', 'ap_pd', 'string');
  assign('userId', 'use_rd', 'string');
  assign('scopes', 'scopes', 'string');
  assign('assignmentType', 'assignmen_type', 'string');
  assign('lastUsed', 'las_tsed', 'string');
  assign('riskFlags', 'ris_klags', 'string');
  return out as Partial<import('./types.js').AppAssignment>;
}

/** Dedup key for AppAssignment: stable identity across vendor pagination quirks. */
export function dedupKeyForAppAssignment(row: Partial<import('./types.js').AppAssignment>): string {
  return [row.assignmentId].map((part) => String(part ?? '')).join('|');
}

/** Diff two AppAssignment states field by field. */
export function diffAppAssignment(entityId: string, before: Partial<import('./types.js').AppAssignment>, after: Partial<import('./types.js').AppAssignment>): AppAssignmentDiff {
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
export function transformAppAssignmentBatch(rows: readonly RawAppAssignmentRow[]): Array<Partial<import('./types.js').AppAssignment>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').AppAssignment>> = [];
  for (const raw of rows) {
    const transformed = transformAppAssignment(raw);
    const key = dedupKeyForAppAssignment(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for AgentIdentity (wire format before transform). */
export interface RawAgentIdentityRow {
  [field: string]: unknown;
}

/** Normalized diff between two AgentIdentity states. */
export interface AgentIdentityDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw okta wire row into a typed AgentIdentity. */
export function transformAgentIdentity(raw: RawAgentIdentityRow): Partial<import('./types.js').AgentIdentity> {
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
  assign('agentId', 'agen_td', 'string');
  assign('displayName', 'displa_yame', 'string');
  assign('ownerSubject', 'owne_rubject', 'string');
  assign('credentialType', 'credentia_lype', 'string');
  assign('expiresAt', 'expire_st', 'string');
  assign('scopes', 'scopes', 'string');
  assign('revoked', 'revoked', 'boolean');
  return out as Partial<import('./types.js').AgentIdentity>;
}

/** Dedup key for AgentIdentity: stable identity across vendor pagination quirks. */
export function dedupKeyForAgentIdentity(row: Partial<import('./types.js').AgentIdentity>): string {
  return [row.agentId].map((part) => String(part ?? '')).join('|');
}

/** Diff two AgentIdentity states field by field. */
export function diffAgentIdentity(entityId: string, before: Partial<import('./types.js').AgentIdentity>, after: Partial<import('./types.js').AgentIdentity>): AgentIdentityDiff {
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
export function transformAgentIdentityBatch(rows: readonly RawAgentIdentityRow[]): Array<Partial<import('./types.js').AgentIdentity>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').AgentIdentity>> = [];
  for (const raw of rows) {
    const transformed = transformAgentIdentity(raw);
    const key = dedupKeyForAgentIdentity(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

