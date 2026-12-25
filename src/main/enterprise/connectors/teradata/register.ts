/**
 * SelfImpulse Enterprise Agent Platform — Connector: Teradata
 *
 * Gateway registration: executors + tool shapes for Teradata.
 *
 * Category: Data & Streaming
 * Enterprise data warehouse queries and workload management.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildTeradataTools } from './tools.js';
import { buildTeradataPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface TeradataStore {
  teradata_table: Map<string, Record<string, unknown>>;
  workload_rule: Map<string, Record<string, unknown>>;
}

function createStore(): TeradataStore {
  return {
    teradata_table: new Map<string, Record<string, unknown>>(),
    workload_rule: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Teradata tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerTeradata(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: TeradataStore = createStore()): void {
  const tools = buildTeradataTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildTeradataPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['teradata.teradata_table.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.teradata_table.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'teradata.teradata_table.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['teradata.teradata_table.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.teradata_table.get(id);
    if (!row) throw new Error('TeradataTable not found: ' + id);
    return row;
  };
  executors['teradata.workload_rule.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.workload_rule.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'teradata.workload_rule.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['teradata.workload_rule.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.workload_rule.get(id);
    if (!row) throw new Error('WorkloadRule not found: ' + id);
    return row;
  };
  executors['teradata.stale_stats'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.teradata_table.values()];
    return computeStaleStats(scope, parsed);
  };
  executors['teradata.starved_workloads'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.workload_rule.values()];
    return computeStarvedWorkloads(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for staleStats over TeradataTable records. */
function computeStaleStats(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'staleStats';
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

/** Business logic for starvedWorkloads over WorkloadRule records. */
function computeStarvedWorkloads(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'starvedWorkloads';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['ruleId'] ?? '').toLowerCase();
    const amount = Number(row['queriesDelayed'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['ruleId'] ?? null),
    computedAtMs: Date.now(),
  };
}

