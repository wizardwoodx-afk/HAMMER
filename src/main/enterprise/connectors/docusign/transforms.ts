/**
 * SelfImpulse Enterprise Agent Platform — Connector: docusign
 * src/connectors/docusign/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Envelope (wire format before transform). */
export interface RawEnvelopeRow {
  [field: string]: unknown;
}

/** Normalized diff between two Envelope states. */
export interface EnvelopeDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw docusign wire row into a typed Envelope. */
export function transformEnvelope(raw: RawEnvelopeRow): Partial<import('./types.js').Envelope> {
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
  assign('envelopeId', 'envelop_ed', 'string');
  assign('templateId', 'templat_ed', 'string');
  assign('signers', 'signers', 'string');
  assign('status', 'status', 'string');
  assign('sentAt', 'sen_tt', 'string');
  assign('completedAt', 'complete_dt', 'string');
  assign('expiryAt', 'expir_yt', 'string');
  assign('customFields', 'custo_mields', 'string');
  return out as Partial<import('./types.js').Envelope>;
}

/** Dedup key for Envelope: stable identity across vendor pagination quirks. */
export function dedupKeyForEnvelope(row: Partial<import('./types.js').Envelope>): string {
  return [row.envelopeId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Envelope states field by field. */
export function diffEnvelope(entityId: string, before: Partial<import('./types.js').Envelope>, after: Partial<import('./types.js').Envelope>): EnvelopeDiff {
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
export function transformEnvelopeBatch(rows: readonly RawEnvelopeRow[]): Array<Partial<import('./types.js').Envelope>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Envelope>> = [];
  for (const raw of rows) {
    const transformed = transformEnvelope(raw);
    const key = dedupKeyForEnvelope(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Template (wire format before transform). */
export interface RawTemplateRow {
  [field: string]: unknown;
}

/** Normalized diff between two Template states. */
export interface TemplateDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw docusign wire row into a typed Template. */
export function transformTemplate(raw: RawTemplateRow): Partial<import('./types.js').Template> {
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
  assign('templateId', 'templat_ed', 'string');
  assign('name', 'name', 'string');
  assign('clauses', 'clauses', 'string');
  assign('version', 'version', 'string');
  assign('lastModifiedBy', 'las_todifie_dy', 'string');
  assign('approvedFor', 'approve_dor', 'string');
  return out as Partial<import('./types.js').Template>;
}

/** Dedup key for Template: stable identity across vendor pagination quirks. */
export function dedupKeyForTemplate(row: Partial<import('./types.js').Template>): string {
  return [row.templateId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Template states field by field. */
export function diffTemplate(entityId: string, before: Partial<import('./types.js').Template>, after: Partial<import('./types.js').Template>): TemplateDiff {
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
export function transformTemplateBatch(rows: readonly RawTemplateRow[]): Array<Partial<import('./types.js').Template>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Template>> = [];
  for (const raw of rows) {
    const transformed = transformTemplate(raw);
    const key = dedupKeyForTemplate(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

