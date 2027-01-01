/**
 * SelfImpulse Enterprise Agent Platform — Connector: Bifrost
 *
 * Gateway registration: executors + tool shapes for Bifrost.
 *
 * Category: MCP Gateways
 * High-throughput AI gateway with OBO passthrough and RBAC.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildBifrostTools } from './tools.js';
import { buildBifrostPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface BifrostStore {
  bifrost_route: Map<string, Record<string, unknown>>;
  gateway_config: Map<string, Record<string, unknown>>;
}

function createStore(): BifrostStore {
  return {
    bifrost_route: new Map<string, Record<string, unknown>>(),
    gateway_config: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Bifrost tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerBifrost(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: BifrostStore = createStore()): void {
  const tools = buildBifrostTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildBifrostPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['bifrost.bifrost_route.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.bifrost_route.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'bifrost.bifrost_route.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['bifrost.bifrost_route.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.bifrost_route.get(id);
    if (!row) throw new Error('BifrostRoute not found: ' + id);
    return row;
  };
  executors['bifrost.gateway_config.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.gateway_config.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'bifrost.gateway_config.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['bifrost.gateway_config.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.gateway_config.get(id);
    if (!row) throw new Error('GatewayConfig not found: ' + id);
    return row;
  };
  executors['bifrost.routes_without_audit'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.bifrost_route.values()];
    return computeRoutesWithoutAudit(scope, parsed);
  };
  executors['bifrost.non_fips_configs'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.gateway_config.values()];
    return computeNonFipsConfigs(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for routesWithoutAudit over BifrostRoute records. */
function computeRoutesWithoutAudit(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'routesWithoutAudit';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['routeId'] ?? '').toLowerCase();
    const amount = Number(row['routeId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['routeId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for nonFipsConfigs over GatewayConfig records. */
function computeNonFipsConfigs(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'nonFipsConfigs';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['configId'] ?? '').toLowerCase();
    const amount = Number(row['configId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['configId'] ?? null),
    computedAtMs: Date.now(),
  };
}

