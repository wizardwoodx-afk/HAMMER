/**
 * SelfImpulse Enterprise Agent Platform — Connector: Cakewalk (agent access governance)
 *
 * Gateway registration: executors + tool shapes for Cakewalk (agent access governance).
 *
 * Category: Identity & NHI
 * Agent access governance: agent-to-app authorization policies and anomaly detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildCakewalkTools } from './tools.js';
import { buildCakewalkPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface CakewalkStore {
  agent_policy: Map<string, Record<string, unknown>>;
  access_event: Map<string, Record<string, unknown>>;
}

function createStore(): CakewalkStore {
  return {
    agent_policy: new Map<string, Record<string, unknown>>(),
    access_event: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Cakewalk (agent access governance) tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerCakewalk(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: CakewalkStore = createStore()): void {
  const tools = buildCakewalkTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildCakewalkPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['cakewalk.agent_policy.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.agent_policy.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'cakewalk.agent_policy.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['cakewalk.agent_policy.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.agent_policy.get(id);
    if (!row) throw new Error('AgentPolicy not found: ' + id);
    return row;
  };
  executors['cakewalk.access_event.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.access_event.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'cakewalk.access_event.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['cakewalk.access_event.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.access_event.get(id);
    if (!row) throw new Error('AccessEvent not found: ' + id);
    return row;
  };
  executors['cakewalk.policies_with_anomalies'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.agent_policy.values()];
    return computePoliciesWithAnomalies(scope, parsed);
  };
  executors['cakewalk.deny_bursts'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.access_event.values()];
    return computeDenyBursts(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for policiesWithAnomalies over AgentPolicy records. */
function computePoliciesWithAnomalies(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'policiesWithAnomalies';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['active'] ?? '').toLowerCase();
    const amount = Number(row['anomalyAlerts'] ?? 0);
    switch (kind) {
      default:
        return amount >= threshold || /(overdue|expired|invalid|fail|non-compliant|noncompliant|rebalanc|stale|unattested|monitor|revoked|dormant|orphan|at-risk|risk|returned|unassigned|cross|missing|near|below|stuck|flaky|starved|unreviewed|pending|standing|duplicated)/i.test(status);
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

/** Business logic for denyBursts over AccessEvent records. */
function computeDenyBursts(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'denyBursts';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['eventId'] ?? '').toLowerCase();
    const amount = Number(row['riskScore'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['eventId'] ?? null),
    computedAtMs: Date.now(),
  };
}

