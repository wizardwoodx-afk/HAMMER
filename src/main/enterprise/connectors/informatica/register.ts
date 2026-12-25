/**
 * SelfImpulse Enterprise Agent Platform — Connector: Informatica
 *
 * Gateway registration: executors + tool shapes for Informatica.
 *
 * Category: Data & Streaming
 * Data integration and quality pipelines.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildInformaticaTools } from './tools.js';
import { buildInformaticaPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface InformaticaStore {
  integration_task: Map<string, Record<string, unknown>>;
  data_quality_rule: Map<string, Record<string, unknown>>;
}

function createStore(): InformaticaStore {
  return {
    integration_task: new Map<string, Record<string, unknown>>(),
    data_quality_rule: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Informatica tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerInformatica(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: InformaticaStore = createStore()): void {
  const tools = buildInformaticaTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildInformaticaPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['informatica.integration_task.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.integration_task.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'informatica.integration_task.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['informatica.integration_task.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.integration_task.get(id);
    if (!row) throw new Error('IntegrationTask not found: ' + id);
    return row;
  };
  executors['informatica.data_quality_rule.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.data_quality_rule.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'informatica.data_quality_rule.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['informatica.data_quality_rule.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.data_quality_rule.get(id);
    if (!row) throw new Error('DataQualityRule not found: ' + id);
    return row;
  };
  executors['informatica.failed_recent_runs'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.integration_task.values()];
    return computeFailedRecentRuns(scope, parsed);
  };
  executors['informatica.columns_with_violations'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.data_quality_rule.values()];
    return computeColumnsWithViolations(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for failedRecentRuns over IntegrationTask records. */
function computeFailedRecentRuns(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'failedRecentRuns';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['lastRunStatus'] ?? '').toLowerCase();
    const amount = Number(row['qualityScore'] ?? 0);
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

/** Business logic for columnsWithViolations over DataQualityRule records. */
function computeColumnsWithViolations(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'columnsWithViolations';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['ruleId'] ?? '').toLowerCase();
    const amount = Number(row['violations'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['ruleId'] ?? null),
    computedAtMs: Date.now(),
  };
}

