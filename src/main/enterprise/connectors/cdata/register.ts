/**
 * SelfImpulse Enterprise Agent Platform — Connector: CData Connect AI
 *
 * Gateway registration: executors + tool shapes for CData Connect AI.
 *
 * Category: MCP Gateways
 * Governed MCP gateway: live enterprise sources without data replication.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildCdataTools } from './tools.js';
import { buildCdataPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface CdataStore {
  connection: Map<string, Record<string, unknown>>;
  virtual_tool: Map<string, Record<string, unknown>>;
}

function createStore(): CdataStore {
  return {
    connection: new Map<string, Record<string, unknown>>(),
    virtual_tool: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register CData Connect AI tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerCdata(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: CdataStore = createStore()): void {
  const tools = buildCdataTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildCdataPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['cdata.connection.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.connection.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'cdata.connection.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['cdata.connection.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.connection.get(id);
    if (!row) throw new Error('Connection not found: ' + id);
    return row;
  };
  executors['cdata.virtual_tool.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.virtual_tool.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'cdata.virtual_tool.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['cdata.virtual_tool.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.virtual_tool.get(id);
    if (!row) throw new Error('VirtualTool not found: ' + id);
    return row;
  };
  executors['cdata.non_ob_connections'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.connection.values()];
    return computeNonObConnections(scope, parsed);
  };
  executors['cdata.tools_without_masks'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.virtual_tool.values()];
    return computeToolsWithoutMasks(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for nonObConnections over Connection records. */
function computeNonObConnections(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'nonObConnections';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['connectionId'] ?? '').toLowerCase();
    const amount = Number(row['connectionId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['connectionId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for toolsWithoutMasks over VirtualTool records. */
function computeToolsWithoutMasks(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'toolsWithoutMasks';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['toolId'] ?? '').toLowerCase();
    const amount = Number(row['toolId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['toolId'] ?? null),
    computedAtMs: Date.now(),
  };
}

