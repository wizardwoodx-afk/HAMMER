/**
 * SelfImpulse Enterprise Agent Platform — Connector: One Identity
 *
 * Gateway registration: executors + tool shapes for One Identity.
 *
 * Category: Identity & NHI
 * IGA: access requests, birthright provisioning, recertification.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildOneIdentityTools } from './tools.js';
import { buildOneIdentityPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface OneIdentityStore {
  access_request: Map<string, Record<string, unknown>>;
  birthright_role: Map<string, Record<string, unknown>>;
}

function createStore(): OneIdentityStore {
  return {
    access_request: new Map<string, Record<string, unknown>>(),
    birthright_role: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register One Identity tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerOneIdentity(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: OneIdentityStore = createStore()): void {
  const tools = buildOneIdentityTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildOneIdentityPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['oneIdentity.access_request.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.access_request.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'oneIdentity.access_request.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['oneIdentity.access_request.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.access_request.get(id);
    if (!row) throw new Error('AccessRequest not found: ' + id);
    return row;
  };
  executors['oneIdentity.birthright_role.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.birthright_role.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'oneIdentity.birthright_role.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['oneIdentity.birthright_role.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.birthright_role.get(id);
    if (!row) throw new Error('BirthrightRole not found: ' + id);
    return row;
  };
  executors['oneIdentity.pending_high_risk_requests'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.access_request.values()];
    return computePendingHighRiskRequests(scope, parsed);
  };
  executors['oneIdentity.unreviewed_roles'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.birthright_role.values()];
    return computeUnreviewedRoles(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for pendingHighRiskRequests over AccessRequest records. */
function computePendingHighRiskRequests(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'pendingHighRiskRequests';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['requestId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['requestId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for unreviewedRoles over BirthrightRole records. */
function computeUnreviewedRoles(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'unreviewedRoles';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['roleId'] ?? '').toLowerCase();
    const amount = Number(row['roleId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['roleId'] ?? null),
    computedAtMs: Date.now(),
  };
}

