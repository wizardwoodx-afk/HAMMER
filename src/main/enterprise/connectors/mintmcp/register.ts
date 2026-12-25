/**
 * SelfImpulse Enterprise Agent Platform — Connector: MintMCP
 *
 * Gateway registration: executors + tool shapes for MintMCP.
 *
 * Category: MCP Gateways
 * MCP server management gateway with per-tool policy enforcement.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildMintmcpTools } from './tools.js';
import { buildMintmcpPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface MintmcpStore {
  mcp_server: Map<string, Record<string, unknown>>;
  tool_invocation_policy: Map<string, Record<string, unknown>>;
}

function createStore(): MintmcpStore {
  return {
    mcp_server: new Map<string, Record<string, unknown>>(),
    tool_invocation_policy: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register MintMCP tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerMintmcp(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: MintmcpStore = createStore()): void {
  const tools = buildMintmcpTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildMintmcpPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['mintmcp.mcp_server.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.mcp_server.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'mintmcp.mcp_server.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['mintmcp.mcp_server.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.mcp_server.get(id);
    if (!row) throw new Error('McpServer not found: ' + id);
    return row;
  };
  executors['mintmcp.tool_invocation_policy.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.tool_invocation_policy.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'mintmcp.tool_invocation_policy.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['mintmcp.tool_invocation_policy.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.tool_invocation_policy.get(id);
    if (!row) throw new Error('ToolInvocationPolicy not found: ' + id);
    return row;
  };
  executors['mintmcp.unaudited_servers'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.mcp_server.values()];
    return computeUnauditedServers(scope, parsed);
  };
  executors['mintmcp.unrestricted_tools'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.tool_invocation_policy.values()];
    return computeUnrestrictedTools(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for unauditedServers over McpServer records. */
function computeUnauditedServers(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'unauditedServers';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['serverId'] ?? '').toLowerCase();
    const amount = Number(row['serverId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['serverId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for unrestrictedTools over ToolInvocationPolicy records. */
function computeUnrestrictedTools(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'unrestrictedTools';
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

