/**
 * SelfImpulse Enterprise Agent Platform — Connector: Modal Sandboxes
 *
 * Gateway registration: executors + tool shapes for Modal Sandboxes.
 *
 * Category: Compute & Sandboxes
 * Safe code execution at scale with snapshotting.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildModalTools } from './tools.js';
import { buildModalPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface ModalStore {
  modal_sandbox: Map<string, Record<string, unknown>>;
  execution: Map<string, Record<string, unknown>>;
}

function createStore(): ModalStore {
  return {
    modal_sandbox: new Map<string, Record<string, unknown>>(),
    execution: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Modal Sandboxes tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerModal(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: ModalStore = createStore()): void {
  const tools = buildModalTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildModalPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['modal.modal_sandbox.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.modal_sandbox.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'modal.modal_sandbox.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['modal.modal_sandbox.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.modal_sandbox.get(id);
    if (!row) throw new Error('ModalSandbox not found: ' + id);
    return row;
  };
  executors['modal.execution.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.execution.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'modal.execution.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['modal.execution.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.execution.get(id);
    if (!row) throw new Error('Execution not found: ' + id);
    return row;
  };
  executors['modal.slow_cold_starts'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.modal_sandbox.values()];
    return computeSlowColdStarts(scope, parsed);
  };
  executors['modal.expensive_executions'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.execution.values()];
    return computeExpensiveExecutions(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for slowColdStarts over ModalSandbox records. */
function computeSlowColdStarts(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'slowColdStarts';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['sandboxId'] ?? '').toLowerCase();
    const amount = Number(row['sandboxId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['sandboxId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for expensiveExecutions over Execution records. */
function computeExpensiveExecutions(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'expensiveExecutions';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['executionId'] ?? '').toLowerCase();
    const amount = Number(row['billedUsd'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['executionId'] ?? null),
    computedAtMs: Date.now(),
  };
}

