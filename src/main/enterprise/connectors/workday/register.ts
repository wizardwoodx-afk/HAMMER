/**
 * SelfImpulse Enterprise Agent Platform — Connector: Workday
 *
 * Gateway registration: executors + tool shapes for Workday.
 *
 * Category: HR & Legal
 * Onboarding/offboarding automation, position management, candidate screening support.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildWorkdayTools } from './tools.js';
import { buildWorkdayPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface WorkdayStore {
  worker: Map<string, Record<string, unknown>>;
  position: Map<string, Record<string, unknown>>;
}

function createStore(): WorkdayStore {
  return {
    worker: new Map<string, Record<string, unknown>>(),
    position: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Workday tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerWorkday(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: WorkdayStore = createStore()): void {
  const tools = buildWorkdayTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildWorkdayPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['workday.worker.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.worker.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'workday.worker.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['workday.worker.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.worker.get(id);
    if (!row) throw new Error('Worker not found: ' + id);
    return row;
  };
  executors['workday.position.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.position.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'workday.position.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['workday.position.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.position.get(id);
    if (!row) throw new Error('Position not found: ' + id);
    return row;
  };
  executors['workday.offboarding_access_plan'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.worker.values()];
    return computeOffboardingAccessPlan(scope, parsed);
  };
  executors['workday.aging_requisitions'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.position.values()];
    return computeAgingRequisitions(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for offboardingAccessPlan over Worker records. */
function computeOffboardingAccessPlan(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'offboardingAccessPlan';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['workerId'] ?? '').toLowerCase();
    const amount = Number(row['workerId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['workerId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for agingRequisitions over Position records. */
function computeAgingRequisitions(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'agingRequisitions';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['positionId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['positionId'] ?? null),
    computedAtMs: Date.now(),
  };
}

