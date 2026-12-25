/**
 * SelfImpulse Enterprise Agent Platform — Connector: CyberArk (Idira)
 *
 * Gateway registration: executors + tool shapes for CyberArk (Idira).
 *
 * Category: Identity & NHI
 * Machine identity security: secrets, standing privilege elimination.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildCyberarkIdiraTools } from './tools.js';
import { buildCyberarkIdiraPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface CyberarkIdiraStore {
  safe: Map<string, Record<string, unknown>>;
  machine_account: Map<string, Record<string, unknown>>;
}

function createStore(): CyberarkIdiraStore {
  return {
    safe: new Map<string, Record<string, unknown>>(),
    machine_account: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register CyberArk (Idira) tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerCyberarkIdira(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: CyberarkIdiraStore = createStore()): void {
  const tools = buildCyberarkIdiraTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildCyberarkIdiraPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['cyberarkIdira.safe.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.safe.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'cyberarkIdira.safe.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['cyberarkIdira.safe.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.safe.get(id);
    if (!row) throw new Error('Safe not found: ' + id);
    return row;
  };
  executors['cyberarkIdira.machine_account.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.machine_account.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'cyberarkIdira.machine_account.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['cyberarkIdira.machine_account.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.machine_account.get(id);
    if (!row) throw new Error('MachineAccount not found: ' + id);
    return row;
  };
  executors['cyberarkIdira.non_compliant_safes'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.safe.values()];
    return computeNonCompliantSafes(scope, parsed);
  };
  executors['cyberarkIdira.standing_privilege_list'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.machine_account.values()];
    return computeStandingPrivilegeList(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for nonCompliantSafes over Safe records. */
function computeNonCompliantSafes(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'nonCompliantSafes';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['compliant'] ?? '').toLowerCase();
    const amount = Number(row['safeId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['safeId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for standingPrivilegeList over MachineAccount records. */
function computeStandingPrivilegeList(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'standingPrivilegeList';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['standingPrivilege'] ?? '').toLowerCase();
    const amount = Number(row['accountId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['accountId'] ?? null),
    computedAtMs: Date.now(),
  };
}

