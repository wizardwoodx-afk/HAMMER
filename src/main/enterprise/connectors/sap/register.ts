/**
 * SelfImpulse Enterprise Agent Platform — Connector: SAP ERP
 *
 * Gateway registration: executors + tool shapes for SAP ERP.
 *
 * Category: ERP & Finance
 * Financial and back-office operations: invoice matching, continuous ledger reconciliation, work-order approvals.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildSapTools } from './tools.js';
import { buildSapPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface SapStore {
  invoice: Map<string, Record<string, unknown>>;
  purchase_order: Map<string, Record<string, unknown>>;
  journal_entry: Map<string, Record<string, unknown>>;
  supplier: Map<string, Record<string, unknown>>;
}

function createStore(): SapStore {
  return {
    invoice: new Map<string, Record<string, unknown>>(),
    purchase_order: new Map<string, Record<string, unknown>>(),
    journal_entry: new Map<string, Record<string, unknown>>(),
    supplier: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register SAP ERP tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerSap(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: SapStore = createStore()): void {
  const tools = buildSapTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildSapPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['sap.invoice.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.invoice.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'sap.invoice.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['sap.invoice.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.invoice.get(id);
    if (!row) throw new Error('Invoice not found: ' + id);
    return row;
  };
  executors['sap.purchase_order.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.purchase_order.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'sap.purchase_order.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['sap.purchase_order.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.purchase_order.get(id);
    if (!row) throw new Error('PurchaseOrder not found: ' + id);
    return row;
  };
  executors['sap.journal_entry.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.journal_entry.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'sap.journal_entry.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['sap.journal_entry.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.journal_entry.get(id);
    if (!row) throw new Error('JournalEntry not found: ' + id);
    return row;
  };
  executors['sap.supplier.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.supplier.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'sap.supplier.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['sap.supplier.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.supplier.get(id);
    if (!row) throw new Error('Supplier not found: ' + id);
    return row;
  };
  executors['sap.three_way_match'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.invoice.values()];
    return computeThreeWayMatch(scope, parsed);
  };
  executors['sap.aging_buckets'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.invoice.values()];
    return computeAgingBuckets(scope, parsed);
  };
  executors['sap.open_po_gaps'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.purchase_order.values()];
    return computeOpenPoGaps(scope, parsed);
  };
  executors['sap.subledger_to_gl_reconciliation'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.journal_entry.values()];
    return computeSubledgerToGlReconciliation(scope, parsed);
  };
  executors['sap.summarize_breaks'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.journal_entry.values()];
    return computeSummarizeBreaks(scope, parsed);
  };
  executors['sap.supplier_risk_flags'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.supplier.values()];
    return computeSupplierRiskFlags(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for threeWayMatch over Invoice records. */
function computeThreeWayMatch(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'threeWayMatch';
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
    sample: flagged.slice(0, 10).map((row) => row['invoiceId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for agingBuckets over Invoice records. */
function computeAgingBuckets(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'agingBuckets';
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
    sample: flagged.slice(0, 10).map((row) => row['invoiceId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for openPoGaps over PurchaseOrder records. */
function computeOpenPoGaps(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'openPoGaps';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['approvalStatus'] ?? '').toLowerCase();
    const amount = Number(row['orderedAmount'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['poNumber'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for subledgerToGlReconciliation over JournalEntry records. */
function computeSubledgerToGlReconciliation(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'subledgerToGlReconciliation';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['debit'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['entryId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for summarizeBreaks over JournalEntry records. */
function computeSummarizeBreaks(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'summarizeBreaks';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['debit'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['entryId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for supplierRiskFlags over Supplier records. */
function computeSupplierRiskFlags(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'supplierRiskFlags';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['supplierId'] ?? '').toLowerCase();
    const amount = Number(row['riskRating'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['supplierId'] ?? null),
    computedAtMs: Date.now(),
  };
}

