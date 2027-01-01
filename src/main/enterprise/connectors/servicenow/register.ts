/**
 * SelfImpulse Enterprise Agent Platform — Connector: ServiceNow
 *
 * Gateway registration: executors + tool shapes for ServiceNow.
 *
 * Category: ITSM & DevOps
 * Autonomous ticket triage, vulnerability patching, obsolete account removal workflows.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildServicenowTools } from './tools.js';
import { buildServicenowPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface ServicenowStore {
  incident: Map<string, Record<string, unknown>>;
  change_request: Map<string, Record<string, unknown>>;
  problem: Map<string, Record<string, unknown>>;
  cmdb_item: Map<string, Record<string, unknown>>;
}

function createStore(): ServicenowStore {
  return {
    incident: new Map<string, Record<string, unknown>>(),
    change_request: new Map<string, Record<string, unknown>>(),
    problem: new Map<string, Record<string, unknown>>(),
    cmdb_item: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register ServiceNow tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerServicenow(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: ServicenowStore = createStore()): void {
  const tools = buildServicenowTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildServicenowPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['servicenow.incident.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.incident.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'servicenow.incident.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['servicenow.incident.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.incident.get(id);
    if (!row) throw new Error('Incident not found: ' + id);
    return row;
  };
  executors['servicenow.change_request.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.change_request.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'servicenow.change_request.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['servicenow.change_request.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.change_request.get(id);
    if (!row) throw new Error('ChangeRequest not found: ' + id);
    return row;
  };
  executors['servicenow.problem.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.problem.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'servicenow.problem.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['servicenow.problem.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.problem.get(id);
    if (!row) throw new Error('Problem not found: ' + id);
    return row;
  };
  executors['servicenow.cmdb_item.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.cmdb_item.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'servicenow.cmdb_item.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['servicenow.cmdb_item.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.cmdb_item.get(id);
    if (!row) throw new Error('CmdbItem not found: ' + id);
    return row;
  };
  executors['servicenow.auto_triage'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.incident.values()];
    return computeAutoTriage(scope, parsed);
  };
  executors['servicenow.reassignment_offenders'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.incident.values()];
    return computeReassignmentOffenders(scope, parsed);
  };
  executors['servicenow.cab_readiness_check'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.change_request.values()];
    return computeCabReadinessCheck(scope, parsed);
  };
  executors['servicenow.problem_trend'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.problem.values()];
    return computeProblemTrend(scope, parsed);
  };
  executors['servicenow.unowned_cis'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.cmdb_item.values()];
    return computeUnownedCis(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for autoTriage over Incident records. */
function computeAutoTriage(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'autoTriage';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['state'] ?? '').toLowerCase();
    const amount = Number(row['incidentId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['incidentId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for reassignmentOffenders over Incident records. */
function computeReassignmentOffenders(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'reassignmentOffenders';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['state'] ?? '').toLowerCase();
    const amount = Number(row['incidentId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['incidentId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for cabReadinessCheck over ChangeRequest records. */
function computeCabReadinessCheck(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'cabReadinessCheck';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['changeId'] ?? '').toLowerCase();
    const amount = Number(row['risk'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['changeId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for problemTrend over Problem records. */
function computeProblemTrend(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'problemTrend';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['knownError'] ?? '').toLowerCase();
    const amount = Number(row['problemId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['problemId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for unownedCis over CmdbItem records. */
function computeUnownedCis(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'unownedCis';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['ciId'] ?? '').toLowerCase();
    const amount = Number(row['ciId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['ciId'] ?? null),
    computedAtMs: Date.now(),
  };
}

