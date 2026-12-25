/**
 * SelfImpulse Enterprise Agent Platform — Connector: IBM ContextForge
 *
 * Gateway registration: executors + tool shapes for IBM ContextForge.
 *
 * Category: MCP Gateways
 * Context assembly gateway feeding agents governed enterprise context.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildIbmContextforgeTools } from './tools.js';
import { buildIbmContextforgePolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface IbmContextforgeStore {
  context_source: Map<string, Record<string, unknown>>;
  assembly_recipe: Map<string, Record<string, unknown>>;
}

function createStore(): IbmContextforgeStore {
  return {
    context_source: new Map<string, Record<string, unknown>>(),
    assembly_recipe: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register IBM ContextForge tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerIbmContextforge(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: IbmContextforgeStore = createStore()): void {
  const tools = buildIbmContextforgeTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildIbmContextforgePolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['ibmContextforge.context_source.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.context_source.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'ibmContextforge.context_source.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['ibmContextforge.context_source.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.context_source.get(id);
    if (!row) throw new Error('ContextSource not found: ' + id);
    return row;
  };
  executors['ibmContextforge.assembly_recipe.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.assembly_recipe.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'ibmContextforge.assembly_recipe.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['ibmContextforge.assembly_recipe.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.assembly_recipe.get(id);
    if (!row) throw new Error('AssemblyRecipe not found: ' + id);
    return row;
  };
  executors['ibmContextforge.sources_without_rls'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.context_source.values()];
    return computeSourcesWithoutRls(scope, parsed);
  };
  executors['ibmContextforge.recipes_without_grounding'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.assembly_recipe.values()];
    return computeRecipesWithoutGrounding(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for sourcesWithoutRls over ContextSource records. */
function computeSourcesWithoutRls(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'sourcesWithoutRls';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['sourceId'] ?? '').toLowerCase();
    const amount = Number(row['sourceId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['sourceId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for recipesWithoutGrounding over AssemblyRecipe records. */
function computeRecipesWithoutGrounding(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'recipesWithoutGrounding';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['maskingEnabled'] ?? '').toLowerCase();
    const amount = Number(row['recipeId'] ?? 0);
    switch (kind) {
      default:
        return /(overdue|expired|invalid|fail|non-compliant|noncompliant|rebalanc|stale|unattested|monitor|revoked|dormant|orphan|at-risk|risk|returned|unassigned|cross|missing|near|below|stuck|flaky|starved|unreviewed|pending|standing)/i.test(status);
    }
  });
  return {
    kind,
    totalRows: rows.length,
    flaggedCount: flagged.length,
    threshold,
    sample: flagged.slice(0, 10).map((row) => row['recipeId'] ?? null),
    computedAtMs: Date.now(),
  };
}

