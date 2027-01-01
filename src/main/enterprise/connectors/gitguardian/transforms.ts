/**
 * SelfImpulse Enterprise Agent Platform — Connector: gitguardian
 * src/connectors/gitguardian/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for SecretIncident (wire format before transform). */
export interface RawSecretIncidentRow {
  [field: string]: unknown;
}

/** Normalized diff between two SecretIncident states. */
export interface SecretIncidentDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw gitguardian wire row into a typed SecretIncident. */
export function transformSecretIncident(raw: RawSecretIncidentRow): Partial<import('./types.js').SecretIncident> {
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
  assign('incidentId', 'inciden_td', 'string');
  assign('secretKind', 'secre_tind', 'string');
  assign('repository', 'repository', 'string');
  assign('commit', 'commit', 'string');
  assign('validity', 'validity', 'string');
  assign('occurrences', 'occurrences', 'number');
  assign('firstSeen', 'firs_teen', 'string');
  assign('rotationDue', 'rotatio_nue', 'string');
  return out as Partial<import('./types.js').SecretIncident>;
}

/** Dedup key for SecretIncident: stable identity across vendor pagination quirks. */
export function dedupKeyForSecretIncident(row: Partial<import('./types.js').SecretIncident>): string {
  return [row.incidentId].map((part) => String(part ?? '')).join('|');
}

/** Diff two SecretIncident states field by field. */
export function diffSecretIncident(entityId: string, before: Partial<import('./types.js').SecretIncident>, after: Partial<import('./types.js').SecretIncident>): SecretIncidentDiff {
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
export function transformSecretIncidentBatch(rows: readonly RawSecretIncidentRow[]): Array<Partial<import('./types.js').SecretIncident>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').SecretIncident>> = [];
  for (const raw of rows) {
    const transformed = transformSecretIncident(raw);
    const key = dedupKeyForSecretIncident(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for MonitoredRepo (wire format before transform). */
export interface RawMonitoredRepoRow {
  [field: string]: unknown;
}

/** Normalized diff between two MonitoredRepo states. */
export interface MonitoredRepoDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw gitguardian wire row into a typed MonitoredRepo. */
export function transformMonitoredRepo(raw: RawMonitoredRepoRow): Partial<import('./types.js').MonitoredRepo> {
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
  assign('repoId', 'rep_od', 'string');
  assign('name', 'name', 'string');
  assign('visibility', 'visibility', 'string');
  assign('branchCoverage', 'branc_hoverage', 'number');
  assign('lastScan', 'las_tcan', 'string');
  return out as Partial<import('./types.js').MonitoredRepo>;
}

/** Dedup key for MonitoredRepo: stable identity across vendor pagination quirks. */
export function dedupKeyForMonitoredRepo(row: Partial<import('./types.js').MonitoredRepo>): string {
  return [row.repoId].map((part) => String(part ?? '')).join('|');
}

/** Diff two MonitoredRepo states field by field. */
export function diffMonitoredRepo(entityId: string, before: Partial<import('./types.js').MonitoredRepo>, after: Partial<import('./types.js').MonitoredRepo>): MonitoredRepoDiff {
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
export function transformMonitoredRepoBatch(rows: readonly RawMonitoredRepoRow[]): Array<Partial<import('./types.js').MonitoredRepo>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').MonitoredRepo>> = [];
  for (const raw of rows) {
    const transformed = transformMonitoredRepo(raw);
    const key = dedupKeyForMonitoredRepo(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

