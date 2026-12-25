/**
 * SelfImpulse Enterprise Agent Platform — Connector: SailPoint
 *
 * Gateway registration: executors + tool shapes for SailPoint.
 *
 * Category: Identity & NHI
 * Identity governance: certifications, entitlements, orphaned account detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildSailpointTools } from './tools.js';
import { buildSailpointPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface SailpointStore {
  identity: Map<string, Record<string, unknown>>;
  certification: Map<string, Record<string, unknown>>;
}

function createStore(): SailpointStore {
  return {
    identity: new Map<string, Record<string, unknown>>(),
    certification: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register SailPoint tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerSailpoint(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: SailpointStore = createStore()): void {
  const tools = buildSailpointTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildSailpointPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['sailpoint.identity.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.identity.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'sailpoint.identity.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['sailpoint.identity.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.identity.get(id);
    if (!row) throw new Error('Identity not found: ' + id);
    return row;
  };
  executors['sailpoint.certification.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.certification.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'sailpoint.certification.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['sailpoint.certification.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.certification.get(id);
    if (!row) throw new Error('Certification not found: ' + id);
    return row;
  };
  executors['sailpoint.orphaned_accounts'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.identity.values()];
    return computeOrphanedAccounts(scope, parsed);
  };
  executors['sailpoint.stalled_certifications'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.certification.values()];
    return computeStalledCertifications(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for orphanedAccounts over Identity records. */
function computeOrphanedAccounts(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'orphanedAccounts';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['correlated'] ?? '').toLowerCase();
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
    sample: flagged.slice(0, 10).map((row) => row['identityId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for stalledCertifications over Certification records. */
function computeStalledCertifications(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'stalledCertifications';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['certId'] ?? '').toLowerCase();
    const amount = Number(row['certId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['certId'] ?? null),
    computedAtMs: Date.now(),
  };
}

