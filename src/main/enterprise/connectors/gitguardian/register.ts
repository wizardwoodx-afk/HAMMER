/**
 * SelfImpulse Enterprise Agent Platform — Connector: GitGuardian
 *
 * Gateway registration: executors + tool shapes for GitGuardian.
 *
 * Category: Identity & NHI
 * Secret exposure detection and rotation for machine identities.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildGitguardianTools } from './tools.js';
import { buildGitguardianPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface GitguardianStore {
  secret_incident: Map<string, Record<string, unknown>>;
  monitored_repo: Map<string, Record<string, unknown>>;
}

function createStore(): GitguardianStore {
  return {
    secret_incident: new Map<string, Record<string, unknown>>(),
    monitored_repo: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register GitGuardian tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerGitguardian(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: GitguardianStore = createStore()): void {
  const tools = buildGitguardianTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildGitguardianPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['gitguardian.secret_incident.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.secret_incident.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'gitguardian.secret_incident.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['gitguardian.secret_incident.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.secret_incident.get(id);
    if (!row) throw new Error('SecretIncident not found: ' + id);
    return row;
  };
  executors['gitguardian.monitored_repo.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.monitored_repo.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'gitguardian.monitored_repo.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['gitguardian.monitored_repo.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.monitored_repo.get(id);
    if (!row) throw new Error('MonitoredRepo not found: ' + id);
    return row;
  };
  executors['gitguardian.valid_unrotated_secrets'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.secret_incident.values()];
    return computeValidUnrotatedSecrets(scope, parsed);
  };
  executors['gitguardian.unscanned_repos'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.monitored_repo.values()];
    return computeUnscannedRepos(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for validUnrotatedSecrets over SecretIncident records. */
function computeValidUnrotatedSecrets(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'validUnrotatedSecrets';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['validity'] ?? '').toLowerCase();
    const amount = Number(row['occurrences'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['incidentId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for unscannedRepos over MonitoredRepo records. */
function computeUnscannedRepos(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'unscannedRepos';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['repoId'] ?? '').toLowerCase();
    const amount = Number(row['repoId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['repoId'] ?? null),
    computedAtMs: Date.now(),
  };
}

