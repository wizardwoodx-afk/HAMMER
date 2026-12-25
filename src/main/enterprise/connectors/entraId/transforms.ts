/**
 * SelfImpulse Enterprise Agent Platform — Connector: entraId
 * src/connectors/entraId/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for EntraUser (wire format before transform). */
export interface RawEntraUserRow {
  [field: string]: unknown;
}

/** Normalized diff between two EntraUser states. */
export interface EntraUserDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw entraId wire row into a typed EntraUser. */
export function transformEntraUser(raw: RawEntraUserRow): Partial<import('./types.js').EntraUser> {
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
  assign('objectId', 'objec_td', 'string');
  assign('upn', 'upn', 'string');
  assign('accountEnabled', 'accoun_tnabled', 'boolean');
  assign('signInRisk', 'sig_n_nisk', 'string');
  assign('mfaMethods', 'mf_aethods', 'string');
  assign('jobTitle', 'jo_bitle', 'string');
  return out as Partial<import('./types.js').EntraUser>;
}

/** Dedup key for EntraUser: stable identity across vendor pagination quirks. */
export function dedupKeyForEntraUser(row: Partial<import('./types.js').EntraUser>): string {
  return [row.objectId].map((part) => String(part ?? '')).join('|');
}

/** Diff two EntraUser states field by field. */
export function diffEntraUser(entityId: string, before: Partial<import('./types.js').EntraUser>, after: Partial<import('./types.js').EntraUser>): EntraUserDiff {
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
export function transformEntraUserBatch(rows: readonly RawEntraUserRow[]): Array<Partial<import('./types.js').EntraUser>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').EntraUser>> = [];
  for (const raw of rows) {
    const transformed = transformEntraUser(raw);
    const key = dedupKeyForEntraUser(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for ServicePrincipal (wire format before transform). */
export interface RawServicePrincipalRow {
  [field: string]: unknown;
}

/** Normalized diff between two ServicePrincipal states. */
export interface ServicePrincipalDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw entraId wire row into a typed ServicePrincipal. */
export function transformServicePrincipal(raw: RawServicePrincipalRow): Partial<import('./types.js').ServicePrincipal> {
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
  assign('spId', 's_pd', 'string');
  assign('displayName', 'displa_yame', 'string');
  assign('appOwnerTenantId', 'ap_pwne_renan_td', 'string');
  assign('permissions', 'permissions', 'string');
  assign('certExpiry', 'cer_txpiry', 'string');
  assign('notes', 'notes', 'string');
  return out as Partial<import('./types.js').ServicePrincipal>;
}

/** Dedup key for ServicePrincipal: stable identity across vendor pagination quirks. */
export function dedupKeyForServicePrincipal(row: Partial<import('./types.js').ServicePrincipal>): string {
  return [row.spId].map((part) => String(part ?? '')).join('|');
}

/** Diff two ServicePrincipal states field by field. */
export function diffServicePrincipal(entityId: string, before: Partial<import('./types.js').ServicePrincipal>, after: Partial<import('./types.js').ServicePrincipal>): ServicePrincipalDiff {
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
export function transformServicePrincipalBatch(rows: readonly RawServicePrincipalRow[]): Array<Partial<import('./types.js').ServicePrincipal>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').ServicePrincipal>> = [];
  for (const raw of rows) {
    const transformed = transformServicePrincipal(raw);
    const key = dedupKeyForServicePrincipal(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for AccessReview (wire format before transform). */
export interface RawAccessReviewRow {
  [field: string]: unknown;
}

/** Normalized diff between two AccessReview states. */
export interface AccessReviewDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw entraId wire row into a typed AccessReview. */
export function transformAccessReview(raw: RawAccessReviewRow): Partial<import('./types.js').AccessReview> {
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
  assign('reviewId', 'revie_wd', 'string');
  assign('scope', 'scope', 'string');
  assign('status', 'status', 'string');
  assign('reviewers', 'reviewers', 'string');
  assign('deadline', 'deadline', 'string');
  assign('deniedSoFar', 'denie_d_oar', 'number');
  return out as Partial<import('./types.js').AccessReview>;
}

/** Dedup key for AccessReview: stable identity across vendor pagination quirks. */
export function dedupKeyForAccessReview(row: Partial<import('./types.js').AccessReview>): string {
  return [row.reviewId].map((part) => String(part ?? '')).join('|');
}

/** Diff two AccessReview states field by field. */
export function diffAccessReview(entityId: string, before: Partial<import('./types.js').AccessReview>, after: Partial<import('./types.js').AccessReview>): AccessReviewDiff {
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
export function transformAccessReviewBatch(rows: readonly RawAccessReviewRow[]): Array<Partial<import('./types.js').AccessReview>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').AccessReview>> = [];
  for (const raw of rows) {
    const transformed = transformAccessReview(raw);
    const key = dedupKeyForAccessReview(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

