/**
 * SelfImpulse Enterprise Agent Platform — Connector: DocuSign
 *
 * Gateway registration: executors + tool shapes for DocuSign.
 *
 * Category: HR & Legal
 * Automated contract and compliance review: envelopes, templates, signing status.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildDocusignTools } from './tools.js';
import { buildDocusignPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface DocusignStore {
  envelope: Map<string, Record<string, unknown>>;
  template: Map<string, Record<string, unknown>>;
}

function createStore(): DocusignStore {
  return {
    envelope: new Map<string, Record<string, unknown>>(),
    template: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register DocuSign tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerDocusign(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: DocusignStore = createStore()): void {
  const tools = buildDocusignTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildDocusignPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['docusign.envelope.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.envelope.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'docusign.envelope.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['docusign.envelope.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.envelope.get(id);
    if (!row) throw new Error('Envelope not found: ' + id);
    return row;
  };
  executors['docusign.template.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.template.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'docusign.template.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['docusign.template.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.template.get(id);
    if (!row) throw new Error('Template not found: ' + id);
    return row;
  };
  executors['docusign.stuck_envelopes'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.envelope.values()];
    return computeStuckEnvelopes(scope, parsed);
  };
  executors['docusign.clause_coverage'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.template.values()];
    return computeClauseCoverage(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for stuckEnvelopes over Envelope records. */
function computeStuckEnvelopes(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'stuckEnvelopes';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['envelopeId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['envelopeId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for clauseCoverage over Template records. */
function computeClauseCoverage(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'clauseCoverage';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['templateId'] ?? '').toLowerCase();
    const amount = Number(row['templateId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['templateId'] ?? null),
    computedAtMs: Date.now(),
  };
}

