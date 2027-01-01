/**
 * SelfImpulse Enterprise Agent Platform — Connector: Oracle E-Business Suite
 *
 * Gateway registration: executors + tool shapes for Oracle E-Business Suite.
 *
 * Category: ERP & Finance
 * Legacy Oracle ERP operations: AP/AR automation, GL reconciliation, expense audit.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildOracleEbsTools } from './tools.js';
import { buildOracleEbsPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface OracleEbsStore {
  ap_invoice: Map<string, Record<string, unknown>>;
  gl_balance: Map<string, Record<string, unknown>>;
}

function createStore(): OracleEbsStore {
  return {
    ap_invoice: new Map<string, Record<string, unknown>>(),
    gl_balance: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Oracle E-Business Suite tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerOracleEbs(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: OracleEbsStore = createStore()): void {
  const tools = buildOracleEbsTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildOracleEbsPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['oracleEbs.ap_invoice.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.ap_invoice.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'oracleEbs.ap_invoice.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['oracleEbs.ap_invoice.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.ap_invoice.get(id);
    if (!row) throw new Error('ApInvoice not found: ' + id);
    return row;
  };
  executors['oracleEbs.gl_balance.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.gl_balance.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'oracleEbs.gl_balance.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['oracleEbs.gl_balance.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.gl_balance.get(id);
    if (!row) throw new Error('GlBalance not found: ' + id);
    return row;
  };
  executors['oracleEbs.release_eligible_holds'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.ap_invoice.values()];
    return computeReleaseEligibleHolds(scope, parsed);
  };
  executors['oracleEbs.duplicate_invoice_check'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.ap_invoice.values()];
    return computeDuplicateInvoiceCheck(scope, parsed);
  };
  executors['oracleEbs.trial_balance_diff'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.gl_balance.values()];
    return computeTrialBalanceDiff(scope, parsed);
  };
  executors['oracleEbs.period_close_checklist'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.gl_balance.values()];
    return computePeriodCloseChecklist(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for releaseEligibleHolds over ApInvoice records. */
function computeReleaseEligibleHolds(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'releaseEligibleHolds';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['approvalStatus'] ?? '').toLowerCase();
    const amount = Number(row['invoiceAmount'] ?? 0);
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

/** Business logic for duplicateInvoiceCheck over ApInvoice records. */
function computeDuplicateInvoiceCheck(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'duplicateInvoiceCheck';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['approvalStatus'] ?? '').toLowerCase();
    const amount = Number(row['invoiceAmount'] ?? 0);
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

/** Business logic for trialBalanceDiff over GlBalance records. */
function computeTrialBalanceDiff(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'trialBalanceDiff';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['ledgerId'] ?? '').toLowerCase();
    const amount = Number(row['ledgerId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['ledgerId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for periodCloseChecklist over GlBalance records. */
function computePeriodCloseChecklist(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'periodCloseChecklist';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['ledgerId'] ?? '').toLowerCase();
    const amount = Number(row['ledgerId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['ledgerId'] ?? null),
    computedAtMs: Date.now(),
  };
}

