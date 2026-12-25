/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Entra ID
 *
 * Gateway registration: executors + tool shapes for Microsoft Entra ID.
 *
 * Category: Identity & NHI
 * Entra ID agent identity governance: service principals, access reviews, conditional access.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildEntraIdTools } from './tools.js';
import { buildEntraIdPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface EntraIdStore {
  entra_user: Map<string, Record<string, unknown>>;
  service_principal: Map<string, Record<string, unknown>>;
  access_review: Map<string, Record<string, unknown>>;
}

function createStore(): EntraIdStore {
  return {
    entra_user: new Map<string, Record<string, unknown>>(),
    service_principal: new Map<string, Record<string, unknown>>(),
    access_review: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Microsoft Entra ID tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerEntraId(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: EntraIdStore = createStore()): void {
  const tools = buildEntraIdTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildEntraIdPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['entraId.entra_user.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.entra_user.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'entraId.entra_user.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['entraId.entra_user.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.entra_user.get(id);
    if (!row) throw new Error('EntraUser not found: ' + id);
    return row;
  };
  executors['entraId.service_principal.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.service_principal.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'entraId.service_principal.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['entraId.service_principal.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.service_principal.get(id);
    if (!row) throw new Error('ServicePrincipal not found: ' + id);
    return row;
  };
  executors['entraId.access_review.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.access_review.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'entraId.access_review.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['entraId.access_review.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.access_review.get(id);
    if (!row) throw new Error('AccessReview not found: ' + id);
    return row;
  };
  executors['entraId.risky_sign_ins'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.entra_user.values()];
    return computeRiskySignIns(scope, parsed);
  };
  executors['entraId.expiring_credentials'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.service_principal.values()];
    return computeExpiringCredentials(scope, parsed);
  };
  executors['entraId.least_privilege_delta'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.service_principal.values()];
    return computeLeastPrivilegeDelta(scope, parsed);
  };
  executors['entraId.overdue_reviews'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.access_review.values()];
    return computeOverdueReviews(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for riskySignIns over EntraUser records. */
function computeRiskySignIns(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'riskySignIns';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['accountEnabled'] ?? '').toLowerCase();
    const amount = Number(row['signInRisk'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['objectId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for expiringCredentials over ServicePrincipal records. */
function computeExpiringCredentials(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'expiringCredentials';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['spId'] ?? '').toLowerCase();
    const amount = Number(row['spId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['spId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for leastPrivilegeDelta over ServicePrincipal records. */
function computeLeastPrivilegeDelta(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'leastPrivilegeDelta';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['spId'] ?? '').toLowerCase();
    const amount = Number(row['spId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['spId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for overdueReviews over AccessReview records. */
function computeOverdueReviews(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'overdueReviews';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['reviewId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['reviewId'] ?? null),
    computedAtMs: Date.now(),
  };
}

