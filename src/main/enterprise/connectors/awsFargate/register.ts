/**
 * SelfImpulse Enterprise Agent Platform — Connector: AWS ECS / Fargate
 *
 * Gateway registration: executors + tool shapes for AWS ECS / Fargate.
 *
 * Category: Compute & Sandboxes
 * Containerized heavy MCP tool execution in isolated task definitions.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildAwsFargateTools } from './tools.js';
import { buildAwsFargatePolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface AwsFargateStore {
  task_definition: Map<string, Record<string, unknown>>;
  fargate_task: Map<string, Record<string, unknown>>;
}

function createStore(): AwsFargateStore {
  return {
    task_definition: new Map<string, Record<string, unknown>>(),
    fargate_task: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register AWS ECS / Fargate tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerAwsFargate(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: AwsFargateStore = createStore()): void {
  const tools = buildAwsFargateTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildAwsFargatePolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['awsFargate.task_definition.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.task_definition.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'awsFargate.task_definition.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['awsFargate.task_definition.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.task_definition.get(id);
    if (!row) throw new Error('TaskDefinition not found: ' + id);
    return row;
  };
  executors['awsFargate.fargate_task.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.fargate_task.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'awsFargate.fargate_task.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['awsFargate.fargate_task.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.fargate_task.get(id);
    if (!row) throw new Error('FargateTask not found: ' + id);
    return row;
  };
  executors['awsFargate.overprivileged_task_roles'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.task_definition.values()];
    return computeOverprivilegedTaskRoles(scope, parsed);
  };
  executors['awsFargate.orphaned_tasks'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.fargate_task.values()];
    return computeOrphanedTasks(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for overprivilegedTaskRoles over TaskDefinition records. */
function computeOverprivilegedTaskRoles(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'overprivilegedTaskRoles';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['taskDefId'] ?? '').toLowerCase();
    const amount = Number(row['taskDefId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['taskDefId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for orphanedTasks over FargateTask records. */
function computeOrphanedTasks(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'orphanedTasks';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['status'] ?? '').toLowerCase();
    const amount = Number(row['costUsd'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['taskId'] ?? null),
    computedAtMs: Date.now(),
  };
}

