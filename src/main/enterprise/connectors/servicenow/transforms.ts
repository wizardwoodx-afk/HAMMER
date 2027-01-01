/**
 * SelfImpulse Enterprise Agent Platform — Connector: servicenow
 * src/connectors/servicenow/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Incident (wire format before transform). */
export interface RawIncidentRow {
  [field: string]: unknown;
}

/** Normalized diff between two Incident states. */
export interface IncidentDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw servicenow wire row into a typed Incident. */
export function transformIncident(raw: RawIncidentRow): Partial<import('./types.js').Incident> {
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
  assign('incidentId', 'incident_id', 'string');
  assign('shortDescription', 'short_description', 'string');
  assign('urgency', 'urgency', 'string');
  assign('impact', 'impact', 'string');
  assign('priority', 'priority', 'string');
  assign('assignmentGroup', 'assignment_group', 'string');
  assign('cmdbCi', 'cmdb_ci', 'string');
  assign('state', 'state', 'string');
  assign('openedAt', 'opened_at', 'string');
  assign('reassignmentCount', 'reassignment_count', 'number');
  return out as Partial<import('./types.js').Incident>;
}

/** Dedup key for Incident: stable identity across vendor pagination quirks. */
export function dedupKeyForIncident(row: Partial<import('./types.js').Incident>): string {
  return [row.incidentId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Incident states field by field. */
export function diffIncident(entityId: string, before: Partial<import('./types.js').Incident>, after: Partial<import('./types.js').Incident>): IncidentDiff {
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
export function transformIncidentBatch(rows: readonly RawIncidentRow[]): Array<Partial<import('./types.js').Incident>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Incident>> = [];
  for (const raw of rows) {
    const transformed = transformIncident(raw);
    const key = dedupKeyForIncident(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for ChangeRequest (wire format before transform). */
export interface RawChangeRequestRow {
  [field: string]: unknown;
}

/** Normalized diff between two ChangeRequest states. */
export interface ChangeRequestDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw servicenow wire row into a typed ChangeRequest. */
export function transformChangeRequest(raw: RawChangeRequestRow): Partial<import('./types.js').ChangeRequest> {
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
  assign('changeId', 'change_id', 'string');
  assign('title', 'title', 'string');
  assign('type', 'type', 'string');
  assign('risk', 'risk', 'string');
  assign('cabRequired', 'cab_required', 'boolean');
  assign('implementationPlan', 'implementation_plan', 'string');
  assign('rollbackPlan', 'rollback_plan', 'string');
  assign('windowStart', 'window_start', 'string');
  assign('windowEnd', 'window_end', 'string');
  return out as Partial<import('./types.js').ChangeRequest>;
}

/** Dedup key for ChangeRequest: stable identity across vendor pagination quirks. */
export function dedupKeyForChangeRequest(row: Partial<import('./types.js').ChangeRequest>): string {
  return [row.changeId].map((part) => String(part ?? '')).join('|');
}

/** Diff two ChangeRequest states field by field. */
export function diffChangeRequest(entityId: string, before: Partial<import('./types.js').ChangeRequest>, after: Partial<import('./types.js').ChangeRequest>): ChangeRequestDiff {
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
export function transformChangeRequestBatch(rows: readonly RawChangeRequestRow[]): Array<Partial<import('./types.js').ChangeRequest>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').ChangeRequest>> = [];
  for (const raw of rows) {
    const transformed = transformChangeRequest(raw);
    const key = dedupKeyForChangeRequest(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Problem (wire format before transform). */
export interface RawProblemRow {
  [field: string]: unknown;
}

/** Normalized diff between two Problem states. */
export interface ProblemDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw servicenow wire row into a typed Problem. */
export function transformProblem(raw: RawProblemRow): Partial<import('./types.js').Problem> {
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
  assign('problemId', 'problem_id', 'string');
  assign('knownError', 'known_error', 'boolean');
  assign('workaround', 'workaround', 'string');
  assign('linkedIncidents', 'linked_incidents', 'string');
  assign('rootCause', 'root_cause', 'string');
  assign('causeCode', 'cause_code', 'string');
  return out as Partial<import('./types.js').Problem>;
}

/** Dedup key for Problem: stable identity across vendor pagination quirks. */
export function dedupKeyForProblem(row: Partial<import('./types.js').Problem>): string {
  return [row.problemId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Problem states field by field. */
export function diffProblem(entityId: string, before: Partial<import('./types.js').Problem>, after: Partial<import('./types.js').Problem>): ProblemDiff {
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
export function transformProblemBatch(rows: readonly RawProblemRow[]): Array<Partial<import('./types.js').Problem>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Problem>> = [];
  for (const raw of rows) {
    const transformed = transformProblem(raw);
    const key = dedupKeyForProblem(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for CmdbItem (wire format before transform). */
export interface RawCmdbItemRow {
  [field: string]: unknown;
}

/** Normalized diff between two CmdbItem states. */
export interface CmdbItemDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw servicenow wire row into a typed CmdbItem. */
export function transformCmdbItem(raw: RawCmdbItemRow): Partial<import('./types.js').CmdbItem> {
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
  assign('ciId', 'ci_id', 'string');
  assign('name', 'name', 'string');
  assign('class', 'class', 'string');
  assign('environment', 'environment', 'string');
  assign('owner', 'owner', 'string');
  assign('lastAudit', 'last_audit', 'string');
  assign('criticality', 'criticality', 'string');
  return out as Partial<import('./types.js').CmdbItem>;
}

/** Dedup key for CmdbItem: stable identity across vendor pagination quirks. */
export function dedupKeyForCmdbItem(row: Partial<import('./types.js').CmdbItem>): string {
  return [row.ciId].map((part) => String(part ?? '')).join('|');
}

/** Diff two CmdbItem states field by field. */
export function diffCmdbItem(entityId: string, before: Partial<import('./types.js').CmdbItem>, after: Partial<import('./types.js').CmdbItem>): CmdbItemDiff {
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
export function transformCmdbItemBatch(rows: readonly RawCmdbItemRow[]): Array<Partial<import('./types.js').CmdbItem>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').CmdbItem>> = [];
  for (const raw of rows) {
    const transformed = transformCmdbItem(raw);
    const key = dedupKeyForCmdbItem(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

