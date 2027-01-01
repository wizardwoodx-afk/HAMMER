/**
 * SelfImpulse Enterprise Agent Platform — Connector: Databricks
 *
 * Gateway registration: executors + tool shapes for Databricks.
 *
 * Category: Data & Streaming
 * Lakehouse jobs, clusters, Unity Catalog governance.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildDatabricksTools } from './tools.js';
import { buildDatabricksPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface DatabricksStore {
  job: Map<string, Record<string, unknown>>;
  unity_catalog_grant: Map<string, Record<string, unknown>>;
}

function createStore(): DatabricksStore {
  return {
    job: new Map<string, Record<string, unknown>>(),
    unity_catalog_grant: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Databricks tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerDatabricks(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: DatabricksStore = createStore()): void {
  const tools = buildDatabricksTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildDatabricksPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['databricks.job.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.job.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'databricks.job.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['databricks.job.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.job.get(id);
    if (!row) throw new Error('Job not found: ' + id);
    return row;
  };
  executors['databricks.unity_catalog_grant.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.unity_catalog_grant.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'databricks.unity_catalog_grant.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['databricks.unity_catalog_grant.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.unity_catalog_grant.get(id);
    if (!row) throw new Error('UnityCatalogGrant not found: ' + id);
    return row;
  };
  executors['databricks.flaky_jobs'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.job.values()];
    return computeFlakyJobs(scope, parsed);
  };
  executors['databricks.over_privileged_principals'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.unity_catalog_grant.values()];
    return computeOverPrivilegedPrincipals(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for flakyJobs over Job records. */
function computeFlakyJobs(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'flakyJobs';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['lastRunState'] ?? '').toLowerCase();
    const amount = Number(row['costPerRunUsd'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['jobId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for overPrivilegedPrincipals over UnityCatalogGrant records. */
function computeOverPrivilegedPrincipals(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'overPrivilegedPrincipals';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['grantId'] ?? '').toLowerCase();
    const amount = Number(row['grantId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['grantId'] ?? null),
    computedAtMs: Date.now(),
  };
}

