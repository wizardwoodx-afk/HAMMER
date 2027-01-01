/**
 * SelfImpulse Enterprise Agent Platform — Connector: Ping Identity
 *
 * Gateway registration: executors + tool shapes for Ping Identity.
 *
 * Category: Identity & NHI
 * Ping IAM: workforce SSO, NHI token policies.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildPingIdentityTools } from './tools.js';
import { buildPingIdentityPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface PingIdentityStore {
  ping_user: Map<string, Record<string, unknown>>;
  token_policy: Map<string, Record<string, unknown>>;
}

function createStore(): PingIdentityStore {
  return {
    ping_user: new Map<string, Record<string, unknown>>(),
    token_policy: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Ping Identity tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerPingIdentity(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: PingIdentityStore = createStore()): void {
  const tools = buildPingIdentityTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildPingIdentityPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['pingIdentity.ping_user.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.ping_user.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'pingIdentity.ping_user.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['pingIdentity.ping_user.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.ping_user.get(id);
    if (!row) throw new Error('PingUser not found: ' + id);
    return row;
  };
  executors['pingIdentity.token_policy.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.token_policy.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'pingIdentity.token_policy.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['pingIdentity.token_policy.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.token_policy.get(id);
    if (!row) throw new Error('TokenPolicy not found: ' + id);
    return row;
  };
  executors['pingIdentity.high_risk_populations'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.ping_user.values()];
    return computeHighRiskPopulations(scope, parsed);
  };
  executors['pingIdentity.policies_with_long_ttl'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.token_policy.values()];
    return computePoliciesWithLongTtl(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for highRiskPopulations over PingUser records. */
function computeHighRiskPopulations(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'highRiskPopulations';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['riskScore'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['userId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for policiesWithLongTtl over TokenPolicy records. */
function computePoliciesWithLongTtl(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'policiesWithLongTtl';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['enforced'] ?? '').toLowerCase();
    const amount = Number(row['policyId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['policyId'] ?? null),
    computedAtMs: Date.now(),
  };
}

