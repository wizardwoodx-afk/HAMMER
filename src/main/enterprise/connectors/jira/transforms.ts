/**
 * SelfImpulse Enterprise Agent Platform — Connector: jira
 * src/connectors/jira/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Issue (wire format before transform). */
export interface RawIssueRow {
  [field: string]: unknown;
}

/** Normalized diff between two Issue states. */
export interface IssueDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw jira wire row into a typed Issue. */
export function transformIssue(raw: RawIssueRow): Partial<import('./types.js').Issue> {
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
  assign('issueKey', 'issueey', 'string');
  assign('summary', 'summary', 'string');
  assign('issueType', 'issueype', 'string');
  assign('status', 'status', 'string');
  assign('assignee', 'assignee', 'string');
  assign('storyPoints', 'storyoints', 'number');
  assign('labels', 'labels', 'string');
  assign('securityLevel', 'securityevel', 'string');
  assign('slaBreached', 'slareached', 'boolean');
  return out as Partial<import('./types.js').Issue>;
}

/** Dedup key for Issue: stable identity across vendor pagination quirks. */
export function dedupKeyForIssue(row: Partial<import('./types.js').Issue>): string {
  return [row.issueKey].map((part) => String(part ?? '')).join('|');
}

/** Diff two Issue states field by field. */
export function diffIssue(entityId: string, before: Partial<import('./types.js').Issue>, after: Partial<import('./types.js').Issue>): IssueDiff {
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
export function transformIssueBatch(rows: readonly RawIssueRow[]): Array<Partial<import('./types.js').Issue>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Issue>> = [];
  for (const raw of rows) {
    const transformed = transformIssue(raw);
    const key = dedupKeyForIssue(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Sprint (wire format before transform). */
export interface RawSprintRow {
  [field: string]: unknown;
}

/** Normalized diff between two Sprint states. */
export interface SprintDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw jira wire row into a typed Sprint. */
export function transformSprint(raw: RawSprintRow): Partial<import('./types.js').Sprint> {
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
  assign('sprintId', 'sprintd', 'string');
  assign('name', 'name', 'string');
  assign('startDate', 'startate', 'string');
  assign('endDate', 'endate', 'string');
  assign('committedPoints', 'committedoints', 'number');
  assign('completedPoints', 'completedoints', 'number');
  assign('carryover', 'carryover', 'string');
  return out as Partial<import('./types.js').Sprint>;
}

/** Dedup key for Sprint: stable identity across vendor pagination quirks. */
export function dedupKeyForSprint(row: Partial<import('./types.js').Sprint>): string {
  return [row.sprintId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Sprint states field by field. */
export function diffSprint(entityId: string, before: Partial<import('./types.js').Sprint>, after: Partial<import('./types.js').Sprint>): SprintDiff {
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
export function transformSprintBatch(rows: readonly RawSprintRow[]): Array<Partial<import('./types.js').Sprint>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Sprint>> = [];
  for (const raw of rows) {
    const transformed = transformSprint(raw);
    const key = dedupKeyForSprint(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

