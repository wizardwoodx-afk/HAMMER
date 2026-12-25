/**
 * SelfImpulse Enterprise Agent Platform — Connector: NetSuite
 *
 * Gateway registration: executors + tool shapes for NetSuite.
 *
 * Category: ERP & Finance
 * NetSuite cloud ERP: vendor bills, journal approvals, account reconciliation.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildNetsuiteTools } from './tools.js';
import { buildNetsuitePolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface NetsuiteStore {
  vendor_bill: Map<string, Record<string, unknown>>;
  account_reconciliation: Map<string, Record<string, unknown>>;
}

function createStore(): NetsuiteStore {
  return {
    vendor_bill: new Map<string, Record<string, unknown>>(),
    account_reconciliation: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register NetSuite tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerNetsuite(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: NetsuiteStore = createStore()): void {
  const tools = buildNetsuiteTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildNetsuitePolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['netsuite.vendor_bill.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.vendor_bill.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'netsuite.vendor_bill.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['netsuite.vendor_bill.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.vendor_bill.get(id);
    if (!row) throw new Error('VendorBill not found: ' + id);
    return row;
  };
  executors['netsuite.account_reconciliation.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.account_reconciliation.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'netsuite.account_reconciliation.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['netsuite.account_reconciliation.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.account_reconciliation.get(id);
    if (!row) throw new Error('AccountReconciliation not found: ' + id);
    return row;
  };
  executors['netsuite.overdue_buckets'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.vendor_bill.values()];
    return computeOverdueBuckets(scope, parsed);
  };
  executors['netsuite.top_unmatched_breaks'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.account_reconciliation.values()];
    return computeTopUnmatchedBreaks(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for overdueBuckets over VendorBill records. */
function computeOverdueBuckets(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'overdueBuckets';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['amount'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['billId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for topUnmatchedBreaks over AccountReconciliation records. */
function computeTopUnmatchedBreaks(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'topUnmatchedBreaks';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['statementBalance'] ?? '').toLowerCase();
    const amount = Number(row['statementBalance'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['reconId'] ?? null),
    computedAtMs: Date.now(),
  };
}

