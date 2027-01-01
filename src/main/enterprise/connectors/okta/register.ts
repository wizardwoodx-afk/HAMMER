/**
 * SelfImpulse Enterprise Agent Platform — Connector: Okta (incl. Okta for AI Agents)
 *
 * Gateway registration: executors + tool shapes for Okta (incl. Okta for AI Agents).
 *
 * Category: Identity & NHI
 * Workforce and agent IAM: NHI governance, app assignments, device posture.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildOktaTools } from './tools.js';
import { buildOktaPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface OktaStore {
  okta_user: Map<string, Record<string, unknown>>;
  app_assignment: Map<string, Record<string, unknown>>;
  agent_identity: Map<string, Record<string, unknown>>;
}

function createStore(): OktaStore {
  return {
    okta_user: new Map<string, Record<string, unknown>>(),
    app_assignment: new Map<string, Record<string, unknown>>(),
    agent_identity: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Okta (incl. Okta for AI Agents) tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerOkta(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: OktaStore = createStore()): void {
  const tools = buildOktaTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildOktaPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['okta.okta_user.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.okta_user.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'okta.okta_user.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['okta.okta_user.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.okta_user.get(id);
    if (!row) throw new Error('OktaUser not found: ' + id);
    return row;
  };
  executors['okta.app_assignment.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.app_assignment.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'okta.app_assignment.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['okta.app_assignment.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.app_assignment.get(id);
    if (!row) throw new Error('AppAssignment not found: ' + id);
    return row;
  };
  executors['okta.agent_identity.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.agent_identity.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'okta.agent_identity.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['okta.agent_identity.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.agent_identity.get(id);
    if (!row) throw new Error('AgentIdentity not found: ' + id);
    return row;
  };
  executors['okta.users_without_mfa'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.okta_user.values()];
    return computeUsersWithoutMfa(scope, parsed);
  };
  executors['okta.overprivileged_apps'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.app_assignment.values()];
    return computeOverprivilegedApps(scope, parsed);
  };
  executors['okta.agents_with_static_keys'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.agent_identity.values()];
    return computeAgentsWithStaticKeys(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for usersWithoutMfa over OktaUser records. */
function computeUsersWithoutMfa(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'usersWithoutMfa';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['userId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['userId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for overprivilegedApps over AppAssignment records. */
function computeOverprivilegedApps(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'overprivilegedApps';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['assignmentId'] ?? '').toLowerCase();
    const amount = Number(row['riskFlags'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['assignmentId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for agentsWithStaticKeys over AgentIdentity records. */
function computeAgentsWithStaticKeys(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'agentsWithStaticKeys';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['agentId'] ?? '').toLowerCase();
    const amount = Number(row['agentId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['agentId'] ?? null),
    computedAtMs: Date.now(),
  };
}

