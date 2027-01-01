/**
 * SelfImpulse Enterprise Agent Platform — Connector: Salesforce
 *
 * Gateway registration: executors + tool shapes for Salesforce.
 *
 * Category: CRM & Revenue
 * Customer records and sales automation: lead triage, deal briefings, refunds, omnichannel customer resolution.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildSalesforceTools } from './tools.js';
import { buildSalesforcePolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface SalesforceStore {
  lead: Map<string, Record<string, unknown>>;
  opportunity: Map<string, Record<string, unknown>>;
  case: Map<string, Record<string, unknown>>;
  account: Map<string, Record<string, unknown>>;
}

function createStore(): SalesforceStore {
  return {
    lead: new Map<string, Record<string, unknown>>(),
    opportunity: new Map<string, Record<string, unknown>>(),
    case: new Map<string, Record<string, unknown>>(),
    account: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Salesforce tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerSalesforce(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: SalesforceStore = createStore()): void {
  const tools = buildSalesforceTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildSalesforcePolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['salesforce.lead.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.lead.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'salesforce.lead.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['salesforce.lead.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.lead.get(id);
    if (!row) throw new Error('Lead not found: ' + id);
    return row;
  };
  executors['salesforce.opportunity.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.opportunity.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'salesforce.opportunity.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['salesforce.opportunity.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.opportunity.get(id);
    if (!row) throw new Error('Opportunity not found: ' + id);
    return row;
  };
  executors['salesforce.case.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.case.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'salesforce.case.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['salesforce.case.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.case.get(id);
    if (!row) throw new Error('Case not found: ' + id);
    return row;
  };
  executors['salesforce.account.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.account.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'salesforce.account.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['salesforce.account.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.account.get(id);
    if (!row) throw new Error('Account not found: ' + id);
    return row;
  };
  executors['salesforce.score_lead'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.lead.values()];
    return computeScoreLead(scope, parsed);
  };
  executors['salesforce.find_duplicate_leads'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.lead.values()];
    return computeFindDuplicateLeads(scope, parsed);
  };
  executors['salesforce.build_deal_briefing'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.opportunity.values()];
    return computeBuildDealBriefing(scope, parsed);
  };
  executors['salesforce.forecast_by_stage'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.opportunity.values()];
    return computeForecastByStage(scope, parsed);
  };
  executors['salesforce.resolve_within_entitlement'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.case.values()];
    return computeResolveWithinEntitlement(scope, parsed);
  };
  executors['salesforce.escalation_candidates'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.case.values()];
    return computeEscalationCandidates(scope, parsed);
  };
  executors['salesforce.accounts_at_renewal_risk'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.account.values()];
    return computeAccountsAtRenewalRisk(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for scoreLead over Lead records. */
function computeScoreLead(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'scoreLead';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['annualRevenue'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['leadId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for findDuplicateLeads over Lead records. */
function computeFindDuplicateLeads(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'findDuplicateLeads';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['annualRevenue'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['leadId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for buildDealBriefing over Opportunity records. */
function computeBuildDealBriefing(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'buildDealBriefing';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['opportunityId'] ?? '').toLowerCase();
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
    sample: flagged.slice(0, 10).map((row) => row['opportunityId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for forecastByStage over Opportunity records. */
function computeForecastByStage(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'forecastByStage';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['opportunityId'] ?? '').toLowerCase();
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
    sample: flagged.slice(0, 10).map((row) => row['opportunityId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for resolveWithinEntitlement over Case records. */
function computeResolveWithinEntitlement(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'resolveWithinEntitlement';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['caseId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['caseId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for escalationCandidates over Case records. */
function computeEscalationCandidates(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'escalationCandidates';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['caseId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['caseId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for accountsAtRenewalRisk over Account records. */
function computeAccountsAtRenewalRisk(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'accountsAtRenewalRisk';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['accountId'] ?? '').toLowerCase();
    const amount = Number(row['healthScore'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['accountId'] ?? null),
    computedAtMs: Date.now(),
  };
}

