/**
 * SelfImpulse Enterprise Agent Platform — Connector: Lunar.dev MCPX
 *
 * Gateway registration: executors + tool shapes for Lunar.dev MCPX.
 *
 * Category: MCP Gateways
 * MCP traffic management: rate limits, quotas, abuse detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildLunarMcpxTools } from './tools.js';
import { buildLunarMcpxPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface LunarMcpxStore {
  traffic_policy: Map<string, Record<string, unknown>>;
  abuse_signal: Map<string, Record<string, unknown>>;
}

function createStore(): LunarMcpxStore {
  return {
    traffic_policy: new Map<string, Record<string, unknown>>(),
    abuse_signal: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Lunar.dev MCPX tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerLunarMcpx(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: LunarMcpxStore = createStore()): void {
  const tools = buildLunarMcpxTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildLunarMcpxPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['lunarMcpx.traffic_policy.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.traffic_policy.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'lunarMcpx.traffic_policy.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['lunarMcpx.traffic_policy.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.traffic_policy.get(id);
    if (!row) throw new Error('TrafficPolicy not found: ' + id);
    return row;
  };
  executors['lunarMcpx.abuse_signal.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.abuse_signal.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'lunarMcpx.abuse_signal.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['lunarMcpx.abuse_signal.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.abuse_signal.get(id);
    if (!row) throw new Error('AbuseSignal not found: ' + id);
    return row;
  };
  executors['lunarMcpx.tools_without_quota'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.traffic_policy.values()];
    return computeToolsWithoutQuota(scope, parsed);
  };
  executors['lunarMcpx.repeat_offenders'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.abuse_signal.values()];
    return computeRepeatOffenders(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for toolsWithoutQuota over TrafficPolicy records. */
function computeToolsWithoutQuota(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'toolsWithoutQuota';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['policyId'] ?? '').toLowerCase();
    const amount = Number(row['policyId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['policyId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for repeatOffenders over AbuseSignal records. */
function computeRepeatOffenders(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'repeatOffenders';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['signalId'] ?? '').toLowerCase();
    const amount = Number(row['occurrences'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['signalId'] ?? null),
    computedAtMs: Date.now(),
  };
}

