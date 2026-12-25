/**
 * SelfImpulse Enterprise Agent Platform — Connector: TrueFoundry
 *
 * Gateway registration: executors + tool shapes for TrueFoundry.
 *
 * Category: MCP Gateways
 * Agent gateway for governed tool routing and audit trails.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildTruefoundryTools } from './tools.js';
import { buildTruefoundryPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface TruefoundryStore {
  agent_service: Map<string, Record<string, unknown>>;
  route_metric: Map<string, Record<string, unknown>>;
}

function createStore(): TruefoundryStore {
  return {
    agent_service: new Map<string, Record<string, unknown>>(),
    route_metric: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register TrueFoundry tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerTruefoundry(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: TruefoundryStore = createStore()): void {
  const tools = buildTruefoundryTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildTruefoundryPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['truefoundry.agent_service.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.agent_service.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'truefoundry.agent_service.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['truefoundry.agent_service.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.agent_service.get(id);
    if (!row) throw new Error('AgentService not found: ' + id);
    return row;
  };
  executors['truefoundry.route_metric.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.route_metric.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'truefoundry.route_metric.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['truefoundry.route_metric.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.route_metric.get(id);
    if (!row) throw new Error('RouteMetric not found: ' + id);
    return row;
  };
  executors['truefoundry.cross_tenant_services'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.agent_service.values()];
    return computeCrossTenantServices(scope, parsed);
  };
  executors['truefoundry.slos_breaching'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.route_metric.values()];
    return computeSlosBreaching(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for crossTenantServices over AgentService records. */
function computeCrossTenantServices(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'crossTenantServices';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['serviceId'] ?? '').toLowerCase();
    const amount = Number(row['serviceId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['serviceId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for slosBreaching over RouteMetric records. */
function computeSlosBreaching(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'slosBreaching';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['metricId'] ?? '').toLowerCase();
    const amount = Number(row['metricId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['metricId'] ?? null),
    computedAtMs: Date.now(),
  };
}

