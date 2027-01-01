/**
 * SelfImpulse Enterprise Agent Platform — Connector: Jira
 *
 * Gateway registration: executors + tool shapes for Jira.
 *
 * Category: ITSM & DevOps
 * Engineering work management: sprint analysis, vulnerability tickets, release tracking.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildJiraTools } from './tools.js';
import { buildJiraPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface JiraStore {
  issue: Map<string, Record<string, unknown>>;
  sprint: Map<string, Record<string, unknown>>;
}

function createStore(): JiraStore {
  return {
    issue: new Map<string, Record<string, unknown>>(),
    sprint: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Jira tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerJira(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: JiraStore = createStore()): void {
  const tools = buildJiraTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildJiraPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['jira.issue.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.issue.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'jira.issue.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['jira.issue.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.issue.get(id);
    if (!row) throw new Error('Issue not found: ' + id);
    return row;
  };
  executors['jira.sprint.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.sprint.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'jira.sprint.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['jira.sprint.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.sprint.get(id);
    if (!row) throw new Error('Sprint not found: ' + id);
    return row;
  };
  executors['jira.security_sla_report'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.issue.values()];
    return computeSecuritySlaReport(scope, parsed);
  };
  executors['jira.unassigned_backlog'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.issue.values()];
    return computeUnassignedBacklog(scope, parsed);
  };
  executors['jira.carryover_analysis'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.sprint.values()];
    return computeCarryoverAnalysis(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for securitySlaReport over Issue records. */
function computeSecuritySlaReport(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'securitySlaReport';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['issueKey'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['issueKey'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for unassignedBacklog over Issue records. */
function computeUnassignedBacklog(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'unassignedBacklog';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['issueKey'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['issueKey'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for carryoverAnalysis over Sprint records. */
function computeCarryoverAnalysis(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'carryoverAnalysis';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['sprintId'] ?? '').toLowerCase();
    const amount = Number(row['sprintId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['sprintId'] ?? null),
    computedAtMs: Date.now(),
  };
}

