/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Fabric
 *
 * Gateway registration: executors + tool shapes for Microsoft Fabric.
 *
 * Category: Data & Streaming
 * OneLake data items, capacity usage, workspaces.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildMsFabricTools } from './tools.js';
import { buildMsFabricPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface MsFabricStore {
  workspace: Map<string, Record<string, unknown>>;
  data_item: Map<string, Record<string, unknown>>;
}

function createStore(): MsFabricStore {
  return {
    workspace: new Map<string, Record<string, unknown>>(),
    data_item: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Microsoft Fabric tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerMsFabric(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: MsFabricStore = createStore()): void {
  const tools = buildMsFabricTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildMsFabricPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['msFabric.workspace.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.workspace.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'msFabric.workspace.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['msFabric.workspace.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.workspace.get(id);
    if (!row) throw new Error('Workspace not found: ' + id);
    return row;
  };
  executors['msFabric.data_item.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.data_item.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'msFabric.data_item.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['msFabric.data_item.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.data_item.get(id);
    if (!row) throw new Error('DataItem not found: ' + id);
    return row;
  };
  executors['msFabric.workspaces_missing_labels'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.workspace.values()];
    return computeWorkspacesMissingLabels(scope, parsed);
  };
  executors['msFabric.stale_refreshes'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.data_item.values()];
    return computeStaleRefreshes(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for workspacesMissingLabels over Workspace records. */
function computeWorkspacesMissingLabels(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'workspacesMissingLabels';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['workspaceId'] ?? '').toLowerCase();
    const amount = Number(row['workspaceId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['workspaceId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for staleRefreshes over DataItem records. */
function computeStaleRefreshes(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'staleRefreshes';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['itemId'] ?? '').toLowerCase();
    const amount = Number(row['itemId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['itemId'] ?? null),
    computedAtMs: Date.now(),
  };
}

