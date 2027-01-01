/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Dynamics 365 Finance
 *
 * Gateway registration: executors + tool shapes for Microsoft Dynamics 365 Finance.
 *
 * Category: ERP & Finance
 * D365 Finance & Operations automation: vendor payments, expense, ledger.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildDynamics365Tools } from './tools.js';
import { buildDynamics365PolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface Dynamics365Store {
  vendor_payment: Map<string, Record<string, unknown>>;
  expense_report: Map<string, Record<string, unknown>>;
}

function createStore(): Dynamics365Store {
  return {
    vendor_payment: new Map<string, Record<string, unknown>>(),
    expense_report: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Microsoft Dynamics 365 Finance tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerDynamics365(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: Dynamics365Store = createStore()): void {
  const tools = buildDynamics365Tools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildDynamics365PolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['dynamics365.vendor_payment.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.vendor_payment.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'dynamics365.vendor_payment.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['dynamics365.vendor_payment.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.vendor_payment.get(id);
    if (!row) throw new Error('VendorPayment not found: ' + id);
    return row;
  };
  executors['dynamics365.expense_report.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.expense_report.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'dynamics365.expense_report.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['dynamics365.expense_report.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.expense_report.get(id);
    if (!row) throw new Error('ExpenseReport not found: ' + id);
    return row;
  };
  executors['dynamics365.returned_payments_followup'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.vendor_payment.values()];
    return computeReturnedPaymentsFollowup(scope, parsed);
  };
  executors['dynamics365.payment_run_summary'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.vendor_payment.values()];
    return computePaymentRunSummary(scope, parsed);
  };
  executors['dynamics365.policy_violations_report'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.expense_report.values()];
    return computePolicyViolationsReport(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for returnedPaymentsFollowup over VendorPayment records. */
function computeReturnedPaymentsFollowup(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'returnedPaymentsFollowup';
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
    sample: flagged.slice(0, 10).map((row) => row['paymentId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for paymentRunSummary over VendorPayment records. */
function computePaymentRunSummary(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'paymentRunSummary';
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
    sample: flagged.slice(0, 10).map((row) => row['paymentId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for policyViolationsReport over ExpenseReport records. */
function computePolicyViolationsReport(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'policyViolationsReport';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['totalAmount'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['reportId'] ?? null),
    computedAtMs: Date.now(),
  };
}

