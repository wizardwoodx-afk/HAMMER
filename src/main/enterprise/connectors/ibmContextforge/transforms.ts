/**
 * SelfImpulse Enterprise Agent Platform — Connector: ibmContextforge
 * src/connectors/ibmContextforge/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for ContextSource (wire format before transform). */
export interface RawContextSourceRow {
  [field: string]: unknown;
}

/** Normalized diff between two ContextSource states. */
export interface ContextSourceDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw ibmContextforge wire row into a typed ContextSource. */
export function transformContextSource(raw: RawContextSourceRow): Partial<import('./types.js').ContextSource> {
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
  assign('sourceId', 'sourc_ed', 'string');
  assign('kind', 'kind', 'string');
  assign('indexFreshnessMs', 'inde_xreshnes_ss', 'number');
  assign('rowLevelSecurity', 'ro_weve_lecurity', 'boolean');
  assign('fieldPolicy', 'fiel_dolicy', 'string');
  return out as Partial<import('./types.js').ContextSource>;
}

/** Dedup key for ContextSource: stable identity across vendor pagination quirks. */
export function dedupKeyForContextSource(row: Partial<import('./types.js').ContextSource>): string {
  return [row.sourceId].map((part) => String(part ?? '')).join('|');
}

/** Diff two ContextSource states field by field. */
export function diffContextSource(entityId: string, before: Partial<import('./types.js').ContextSource>, after: Partial<import('./types.js').ContextSource>): ContextSourceDiff {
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
export function transformContextSourceBatch(rows: readonly RawContextSourceRow[]): Array<Partial<import('./types.js').ContextSource>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').ContextSource>> = [];
  for (const raw of rows) {
    const transformed = transformContextSource(raw);
    const key = dedupKeyForContextSource(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for AssemblyRecipe (wire format before transform). */
export interface RawAssemblyRecipeRow {
  [field: string]: unknown;
}

/** Normalized diff between two AssemblyRecipe states. */
export interface AssemblyRecipeDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw ibmContextforge wire row into a typed AssemblyRecipe. */
export function transformAssemblyRecipe(raw: RawAssemblyRecipeRow): Partial<import('./types.js').AssemblyRecipe> {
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
  assign('recipeId', 'recip_ed', 'string');
  assign('inputs', 'inputs', 'string');
  assign('maskingEnabled', 'maskin_gnabled', 'boolean');
  assign('tokenBudget', 'toke_nudget', 'number');
  assign('groundingRequired', 'groundin_gequired', 'boolean');
  return out as Partial<import('./types.js').AssemblyRecipe>;
}

/** Dedup key for AssemblyRecipe: stable identity across vendor pagination quirks. */
export function dedupKeyForAssemblyRecipe(row: Partial<import('./types.js').AssemblyRecipe>): string {
  return [row.recipeId].map((part) => String(part ?? '')).join('|');
}

/** Diff two AssemblyRecipe states field by field. */
export function diffAssemblyRecipe(entityId: string, before: Partial<import('./types.js').AssemblyRecipe>, after: Partial<import('./types.js').AssemblyRecipe>): AssemblyRecipeDiff {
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
export function transformAssemblyRecipeBatch(rows: readonly RawAssemblyRecipeRow[]): Array<Partial<import('./types.js').AssemblyRecipe>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').AssemblyRecipe>> = [];
  for (const raw of rows) {
    const transformed = transformAssemblyRecipe(raw);
    const key = dedupKeyForAssemblyRecipe(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

