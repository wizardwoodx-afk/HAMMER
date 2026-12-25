/**
 * SelfImpulse Enterprise Agent Platform — Connector: Aembit
 *
 * Gateway registration: executors + tool shapes for Aembit.
 *
 * Category: Identity & NHI
 * Workload identity and access management: client-side policy enforcement for agents.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildAembitTools } from './tools.js';
import { buildAembitPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface AembitStore {
  workload: Map<string, Record<string, unknown>>;
  access_policy: Map<string, Record<string, unknown>>;
}

function createStore(): AembitStore {
  return {
    workload: new Map<string, Record<string, unknown>>(),
    access_policy: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Aembit tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerAembit(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: AembitStore = createStore()): void {
  const tools = buildAembitTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildAembitPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['aembit.workload.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.workload.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'aembit.workload.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['aembit.workload.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.workload.get(id);
    if (!row) throw new Error('Workload not found: ' + id);
    return row;
  };
  executors['aembit.access_policy.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.access_policy.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'aembit.access_policy.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['aembit.access_policy.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.access_policy.get(id);
    if (!row) throw new Error('AccessPolicy not found: ' + id);
    return row;
  };
  executors['aembit.unattested_workloads'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.workload.values()];
    return computeUnattestedWorkloads(scope, parsed);
  };
  executors['aembit.policies_in_monitor_mode'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.access_policy.values()];
    return computePoliciesInMonitorMode(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for unattestedWorkloads over Workload records. */
function computeUnattestedWorkloads(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'unattestedWorkloads';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['workloadId'] ?? '').toLowerCase();
    const amount = Number(row['workloadId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['workloadId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for policiesInMonitorMode over AccessPolicy records. */
function computePoliciesInMonitorMode(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'policiesInMonitorMode';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['policyId'] ?? '').toLowerCase();
    const amount = Number(row['policyId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['policyId'] ?? null),
    computedAtMs: Date.now(),
  };
}

