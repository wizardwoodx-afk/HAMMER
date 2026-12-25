/**
 * SelfImpulse Enterprise Agent Platform — Connector: salesforce
 * src/connectors/salesforce/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Lead (wire format before transform). */
export interface RawLeadRow {
  [field: string]: unknown;
}

/** Normalized diff between two Lead states. */
export interface LeadDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw salesforce wire row into a typed Lead. */
export function transformLead(raw: RawLeadRow): Partial<import('./types.js').Lead> {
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
  assign('leadId', 'lead_id', 'string');
  assign('firstName', 'first_name', 'string');
  assign('lastName', 'last_name', 'string');
  assign('email', 'email', 'string');
  assign('company', 'company', 'string');
  assign('leadSource', 'lead_source', 'string');
  assign('status', 'status', 'string');
  assign('annualRevenue', 'annual_revenue', 'number');
  assign('ownerId', 'owner_id', 'string');
  assign('createdAt', 'created_at', 'string');
  return out as Partial<import('./types.js').Lead>;
}

/** Dedup key for Lead: stable identity across vendor pagination quirks. */
export function dedupKeyForLead(row: Partial<import('./types.js').Lead>): string {
  return [row.leadId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Lead states field by field. */
export function diffLead(entityId: string, before: Partial<import('./types.js').Lead>, after: Partial<import('./types.js').Lead>): LeadDiff {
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
export function transformLeadBatch(rows: readonly RawLeadRow[]): Array<Partial<import('./types.js').Lead>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Lead>> = [];
  for (const raw of rows) {
    const transformed = transformLead(raw);
    const key = dedupKeyForLead(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Opportunity (wire format before transform). */
export interface RawOpportunityRow {
  [field: string]: unknown;
}

/** Normalized diff between two Opportunity states. */
export interface OpportunityDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw salesforce wire row into a typed Opportunity. */
export function transformOpportunity(raw: RawOpportunityRow): Partial<import('./types.js').Opportunity> {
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
  assign('opportunityId', 'opportunity_id', 'string');
  assign('name', 'name', 'string');
  assign('accountId', 'account_id', 'string');
  assign('stage', 'stage', 'string');
  assign('amount', 'amount', 'number');
  assign('probability', 'probability', 'number');
  assign('closeDate', 'close_date', 'string');
  assign('competitor', 'competitor', 'string');
  assign('nextStep', 'next_step', 'string');
  assign('lastStageChangeAt', 'last_stage_change_at', 'string');
  return out as Partial<import('./types.js').Opportunity>;
}

/** Dedup key for Opportunity: stable identity across vendor pagination quirks. */
export function dedupKeyForOpportunity(row: Partial<import('./types.js').Opportunity>): string {
  return [row.opportunityId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Opportunity states field by field. */
export function diffOpportunity(entityId: string, before: Partial<import('./types.js').Opportunity>, after: Partial<import('./types.js').Opportunity>): OpportunityDiff {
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
export function transformOpportunityBatch(rows: readonly RawOpportunityRow[]): Array<Partial<import('./types.js').Opportunity>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Opportunity>> = [];
  for (const raw of rows) {
    const transformed = transformOpportunity(raw);
    const key = dedupKeyForOpportunity(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Case (wire format before transform). */
export interface RawCaseRow {
  [field: string]: unknown;
}

/** Normalized diff between two Case states. */
export interface CaseDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw salesforce wire row into a typed Case. */
export function transformCase(raw: RawCaseRow): Partial<import('./types.js').Case> {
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
  assign('caseId', 'case_id', 'string');
  assign('subject', 'subject', 'string');
  assign('description', 'description', 'string');
  assign('status', 'status', 'string');
  assign('priority', 'priority', 'string');
  assign('origin', 'origin', 'string');
  assign('contactId', 'contact_id', 'string');
  assign('entitlementId', 'entitlement_id', 'string');
  assign('slaDueAt', 'sla_due_at', 'string');
  assign('escalated', 'escalated', 'boolean');
  return out as Partial<import('./types.js').Case>;
}

/** Dedup key for Case: stable identity across vendor pagination quirks. */
export function dedupKeyForCase(row: Partial<import('./types.js').Case>): string {
  return [row.caseId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Case states field by field. */
export function diffCase(entityId: string, before: Partial<import('./types.js').Case>, after: Partial<import('./types.js').Case>): CaseDiff {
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
export function transformCaseBatch(rows: readonly RawCaseRow[]): Array<Partial<import('./types.js').Case>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Case>> = [];
  for (const raw of rows) {
    const transformed = transformCase(raw);
    const key = dedupKeyForCase(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Account (wire format before transform). */
export interface RawAccountRow {
  [field: string]: unknown;
}

/** Normalized diff between two Account states. */
export interface AccountDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw salesforce wire row into a typed Account. */
export function transformAccount(raw: RawAccountRow): Partial<import('./types.js').Account> {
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
  assign('accountId', 'account_id', 'string');
  assign('name', 'name', 'string');
  assign('industry', 'industry', 'string');
  assign('region', 'region', 'string');
  assign('tier', 'tier', 'string');
  assign('healthScore', 'health_score', 'number');
  assign('arrUsd', 'arr_usd', 'number');
  assign('renewalDate', 'renewal_date', 'string');
  return out as Partial<import('./types.js').Account>;
}

/** Dedup key for Account: stable identity across vendor pagination quirks. */
export function dedupKeyForAccount(row: Partial<import('./types.js').Account>): string {
  return [row.accountId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Account states field by field. */
export function diffAccount(entityId: string, before: Partial<import('./types.js').Account>, after: Partial<import('./types.js').Account>): AccountDiff {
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
export function transformAccountBatch(rows: readonly RawAccountRow[]): Array<Partial<import('./types.js').Account>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Account>> = [];
  for (const raw of rows) {
    const transformed = transformAccount(raw);
    const key = dedupKeyForAccount(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

