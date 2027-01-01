/**
 * SelfImpulse Enterprise Agent Platform — Connector: cyberarkIdira
 * src/connectors/cyberarkIdira/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Safe (wire format before transform). */
export interface RawSafeRow {
  [field: string]: unknown;
}

/** Normalized diff between two Safe states. */
export interface SafeDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw cyberarkIdira wire row into a typed Safe. */
export function transformSafe(raw: RawSafeRow): Partial<import('./types.js').Safe> {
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
  assign('safeId', 'saf_ed', 'string');
  assign('name', 'name', 'string');
  assign('memberCount', 'membe_rount', 'number');
  assign('rotationPolicyDays', 'rotatio_nolic_yays', 'number');
  assign('lastRotation', 'las_totation', 'string');
  assign('compliant', 'compliant', 'boolean');
  return out as Partial<import('./types.js').Safe>;
}

/** Dedup key for Safe: stable identity across vendor pagination quirks. */
export function dedupKeyForSafe(row: Partial<import('./types.js').Safe>): string {
  return [row.safeId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Safe states field by field. */
export function diffSafe(entityId: string, before: Partial<import('./types.js').Safe>, after: Partial<import('./types.js').Safe>): SafeDiff {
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
export function transformSafeBatch(rows: readonly RawSafeRow[]): Array<Partial<import('./types.js').Safe>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Safe>> = [];
  for (const raw of rows) {
    const transformed = transformSafe(raw);
    const key = dedupKeyForSafe(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for MachineAccount (wire format before transform). */
export interface RawMachineAccountRow {
  [field: string]: unknown;
}

/** Normalized diff between two MachineAccount states. */
export interface MachineAccountDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw cyberarkIdira wire row into a typed MachineAccount. */
export function transformMachineAccount(raw: RawMachineAccountRow): Partial<import('./types.js').MachineAccount> {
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
  assign('accountId', 'accoun_td', 'string');
  assign('platform', 'platform', 'string');
  assign('secretType', 'secre_type', 'string');
  assign('standingPrivilege', 'standin_grivilege', 'boolean');
  assign('jitEnabled', 'ji_tnabled', 'boolean');
  assign('lastUsed', 'las_tsed', 'string');
  return out as Partial<import('./types.js').MachineAccount>;
}

/** Dedup key for MachineAccount: stable identity across vendor pagination quirks. */
export function dedupKeyForMachineAccount(row: Partial<import('./types.js').MachineAccount>): string {
  return [row.accountId].map((part) => String(part ?? '')).join('|');
}

/** Diff two MachineAccount states field by field. */
export function diffMachineAccount(entityId: string, before: Partial<import('./types.js').MachineAccount>, after: Partial<import('./types.js').MachineAccount>): MachineAccountDiff {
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
export function transformMachineAccountBatch(rows: readonly RawMachineAccountRow[]): Array<Partial<import('./types.js').MachineAccount>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').MachineAccount>> = [];
  for (const raw of rows) {
    const transformed = transformMachineAccount(raw);
    const key = dedupKeyForMachineAccount(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

