/**
 * SelfImpulse Enterprise Agent Platform — Connector: Snowflake
 *
 * Gateway registration: executors + tool shapes for Snowflake.
 *
 * Category: Data & Streaming
 * Governed structured retrieval and analytics queries.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildSnowflakeTools } from './tools.js';
import { buildSnowflakePolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface SnowflakeStore {
  snowflake_table: Map<string, Record<string, unknown>>;
  query: Map<string, Record<string, unknown>>;
}

function createStore(): SnowflakeStore {
  return {
    snowflake_table: new Map<string, Record<string, unknown>>(),
    query: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Snowflake tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerSnowflake(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: SnowflakeStore = createStore()): void {
  const tools = buildSnowflakeTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildSnowflakePolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['snowflake.snowflake_table.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.snowflake_table.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'snowflake.snowflake_table.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['snowflake.snowflake_table.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.snowflake_table.get(id);
    if (!row) throw new Error('SnowflakeTable not found: ' + id);
    return row;
  };
  executors['snowflake.query.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.query.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'snowflake.query.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['snowflake.query.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.query.get(id);
    if (!row) throw new Error('Query not found: ' + id);
    return row;
  };
  executors['snowflake.tables_without_tags'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.snowflake_table.values()];
    return computeTablesWithoutTags(scope, parsed);
  };
  executors['snowflake.expensive_queries'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.query.values()];
    return computeExpensiveQueries(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for tablesWithoutTags over SnowflakeTable records. */
function computeTablesWithoutTags(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'tablesWithoutTags';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['tableId'] ?? '').toLowerCase();
    const amount = Number(row['tableId'] ?? 0);
    switch (kind) {
      default:
        return true;
    }
  });
  return {
    kind,
    totalRows: rows.length,
    flaggedCount: flagged.length,
    threshold,
    sample: flagged.slice(0, 10).map((row) => row['tableId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for expensiveQueries over Query records. */
function computeExpensiveQueries(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'expensiveQueries';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['queryId'] ?? '').toLowerCase();
    const amount = Number(row['creditsUsed'] ?? 0);
    switch (kind) {
      default:
        return amount >= threshold;
    }
  });
  return {
    kind,
    totalRows: rows.length,
    flaggedCount: flagged.length,
    threshold,
    sample: flagged.slice(0, 10).map((row) => row['queryId'] ?? null),
    computedAtMs: Date.now(),
  };
}

