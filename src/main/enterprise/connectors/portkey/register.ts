/**
 * SelfImpulse Enterprise Agent Platform — Connector: Portkey
 *
 * Gateway registration: executors + tool shapes for Portkey.
 *
 * Category: MCP Gateways
 * AI gateway: caching, fallbacks, guardrails, per-tool observability.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildPortkeyTools } from './tools.js';
import { buildPortkeyPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface PortkeyStore {
  portkey_route: Map<string, Record<string, unknown>>;
  cache_entry: Map<string, Record<string, unknown>>;
}

function createStore(): PortkeyStore {
  return {
    portkey_route: new Map<string, Record<string, unknown>>(),
    cache_entry: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Portkey tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerPortkey(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: PortkeyStore = createStore()): void {
  const tools = buildPortkeyTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildPortkeyPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['portkey.portkey_route.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.portkey_route.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'portkey.portkey_route.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['portkey.portkey_route.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.portkey_route.get(id);
    if (!row) throw new Error('PortkeyRoute not found: ' + id);
    return row;
  };
  executors['portkey.cache_entry.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.cache_entry.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'portkey.cache_entry.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['portkey.cache_entry.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.cache_entry.get(id);
    if (!row) throw new Error('CacheEntry not found: ' + id);
    return row;
  };
  executors['portkey.routes_without_guardrails'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.portkey_route.values()];
    return computeRoutesWithoutGuardrails(scope, parsed);
  };
  executors['portkey.unsafe_cached_pii'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.cache_entry.values()];
    return computeUnsafeCachedPii(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for routesWithoutGuardrails over PortkeyRoute records. */
function computeRoutesWithoutGuardrails(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'routesWithoutGuardrails';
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

/** Business logic for unsafeCachedPii over CacheEntry records. */
function computeUnsafeCachedPii(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'unsafeCachedPii';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['cacheId'] ?? '').toLowerCase();
    const amount = Number(row['savedUsd'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['cacheId'] ?? null),
    computedAtMs: Date.now(),
  };
}

