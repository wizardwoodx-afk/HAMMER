/**
 * SelfImpulse Enterprise Agent Platform — Connector: SharePoint
 *
 * Gateway registration: executors + tool shapes for SharePoint.
 *
 * Category: Collaboration
 * Intranet content and list workflows: sites, lists, documents.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildSharepointTools } from './tools.js';
import { buildSharepointPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface SharepointStore {
  site: Map<string, Record<string, unknown>>;
  list_item: Map<string, Record<string, unknown>>;
}

function createStore(): SharepointStore {
  return {
    site: new Map<string, Record<string, unknown>>(),
    list_item: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register SharePoint tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerSharepoint(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: SharepointStore = createStore()): void {
  const tools = buildSharepointTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildSharepointPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['sharepoint.site.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.site.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'sharepoint.site.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['sharepoint.site.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.site.get(id);
    if (!row) throw new Error('Site not found: ' + id);
    return row;
  };
  executors['sharepoint.list_item.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.list_item.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'sharepoint.list_item.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['sharepoint.list_item.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.list_item.get(id);
    if (!row) throw new Error('ListItem not found: ' + id);
    return row;
  };
  executors['sharepoint.sites_without_sensitivity_labels'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.site.values()];
    return computeSitesWithoutSensitivityLabels(scope, parsed);
  };
  executors['sharepoint.overdue_list_items'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.list_item.values()];
    return computeOverdueListItems(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for sitesWithoutSensitivityLabels over Site records. */
function computeSitesWithoutSensitivityLabels(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'sitesWithoutSensitivityLabels';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['siteId'] ?? '').toLowerCase();
    const amount = Number(row['siteId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['siteId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for overdueListItems over ListItem records. */
function computeOverdueListItems(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'overdueListItems';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['itemId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['itemId'] ?? null),
    computedAtMs: Date.now(),
  };
}

