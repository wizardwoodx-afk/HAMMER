/**
 * SelfImpulse Enterprise Agent Platform — Connector: QuickBooks Online
 *
 * Gateway registration: executors + tool shapes for QuickBooks Online.
 *
 * Category: ERP & Finance
 * SMB finance operations: customer refunds, invoice status, expense review.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildQuickbooksTools } from './tools.js';
import { buildQuickbooksPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface QuickbooksStore {
  customer: Map<string, Record<string, unknown>>;
  refund_receipt: Map<string, Record<string, unknown>>;
}

function createStore(): QuickbooksStore {
  return {
    customer: new Map<string, Record<string, unknown>>(),
    refund_receipt: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register QuickBooks Online tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerQuickbooks(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: QuickbooksStore = createStore()): void {
  const tools = buildQuickbooksTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildQuickbooksPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['quickbooks.customer.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.customer.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'quickbooks.customer.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['quickbooks.customer.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.customer.get(id);
    if (!row) throw new Error('Customer not found: ' + id);
    return row;
  };
  executors['quickbooks.refund_receipt.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.refund_receipt.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'quickbooks.refund_receipt.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['quickbooks.refund_receipt.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.refund_receipt.get(id);
    if (!row) throw new Error('RefundReceipt not found: ' + id);
    return row;
  };
  executors['quickbooks.customers_with_overdue_balance'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.customer.values()];
    return computeCustomersWithOverdueBalance(scope, parsed);
  };
  executors['quickbooks.entitlement_check'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.refund_receipt.values()];
    return computeEntitlementCheck(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for customersWithOverdueBalance over Customer records. */
function computeCustomersWithOverdueBalance(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'customersWithOverdueBalance';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['customerId'] ?? '').toLowerCase();
    const amount = Number(row['balance'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['customerId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for entitlementCheck over RefundReceipt records. */
function computeEntitlementCheck(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'entitlementCheck';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['refundId'] ?? '').toLowerCase();
    const amount = Number(row['amount'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['refundId'] ?? null),
    computedAtMs: Date.now(),
  };
}

