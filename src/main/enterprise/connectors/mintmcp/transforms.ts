/**
 * SelfImpulse Enterprise Agent Platform — Connector: mintmcp
 * src/connectors/mintmcp/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for McpServer (wire format before transform). */
export interface RawMcpServerRow {
  [field: string]: unknown;
}

/** Normalized diff between two McpServer states. */
export interface McpServerDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw mintmcp wire row into a typed McpServer. */
export function transformMcpServer(raw: RawMcpServerRow): Partial<import('./types.js').McpServer> {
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
  assign('serverId', 'serve_rd', 'string');
  assign('name', 'name', 'string');
  assign('transport', 'transport', 'string');
  assign('toolCount', 'too_lount', 'number');
  assign('requiresApproval', 'require_spproval', 'string');
  assign('lastAudit', 'las_tudit', 'string');
  return out as Partial<import('./types.js').McpServer>;
}

/** Dedup key for McpServer: stable identity across vendor pagination quirks. */
export function dedupKeyForMcpServer(row: Partial<import('./types.js').McpServer>): string {
  return [row.serverId].map((part) => String(part ?? '')).join('|');
}

/** Diff two McpServer states field by field. */
export function diffMcpServer(entityId: string, before: Partial<import('./types.js').McpServer>, after: Partial<import('./types.js').McpServer>): McpServerDiff {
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
export function transformMcpServerBatch(rows: readonly RawMcpServerRow[]): Array<Partial<import('./types.js').McpServer>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').McpServer>> = [];
  for (const raw of rows) {
    const transformed = transformMcpServer(raw);
    const key = dedupKeyForMcpServer(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for ToolInvocationPolicy (wire format before transform). */
export interface RawToolInvocationPolicyRow {
  [field: string]: unknown;
}

/** Normalized diff between two ToolInvocationPolicy states. */
export interface ToolInvocationPolicyDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw mintmcp wire row into a typed ToolInvocationPolicy. */
export function transformToolInvocationPolicy(raw: RawToolInvocationPolicyRow): Partial<import('./types.js').ToolInvocationPolicy> {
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
  assign('toolPattern', 'too_lattern', 'string');
  assign('ratePerMinute', 'rat_ee_rinute', 'number');
  assign('approvalTier', 'approva_lier', 'string');
  assign('logLevel', 'lo_gevel', 'string');
  return out as Partial<import('./types.js').ToolInvocationPolicy>;
}

/** Dedup key for ToolInvocationPolicy: stable identity across vendor pagination quirks. */
export function dedupKeyForToolInvocationPolicy(row: Partial<import('./types.js').ToolInvocationPolicy>): string {
  return [row.policyId].map((part) => String(part ?? '')).join('|');
}

/** Diff two ToolInvocationPolicy states field by field. */
export function diffToolInvocationPolicy(entityId: string, before: Partial<import('./types.js').ToolInvocationPolicy>, after: Partial<import('./types.js').ToolInvocationPolicy>): ToolInvocationPolicyDiff {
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
export function transformToolInvocationPolicyBatch(rows: readonly RawToolInvocationPolicyRow[]): Array<Partial<import('./types.js').ToolInvocationPolicy>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').ToolInvocationPolicy>> = [];
  for (const raw of rows) {
    const transformed = transformToolInvocationPolicy(raw);
    const key = dedupKeyForToolInvocationPolicy(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

