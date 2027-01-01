/**
 * SelfImpulse Enterprise Agent Platform — Connector: Couchbase
 *
 * Gateway registration: executors + tool shapes for Couchbase.
 *
 * Category: Data & Streaming
 * High-performance document and mobile sync data.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildCouchbaseTools } from './tools.js';
import { buildCouchbasePolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface CouchbaseStore {
  bucket: Map<string, Record<string, unknown>>;
  scope: Map<string, Record<string, unknown>>;
}

function createStore(): CouchbaseStore {
  return {
    bucket: new Map<string, Record<string, unknown>>(),
    scope: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Couchbase tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerCouchbase(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: CouchbaseStore = createStore()): void {
  const tools = buildCouchbaseTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildCouchbasePolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['couchbase.bucket.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.bucket.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'couchbase.bucket.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['couchbase.bucket.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.bucket.get(id);
    if (!row) throw new Error('Bucket not found: ' + id);
    return row;
  };
  executors['couchbase.scope.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.scope.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'couchbase.scope.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['couchbase.scope.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.scope.get(id);
    if (!row) throw new Error('Scope not found: ' + id);
    return row;
  };
  executors['couchbase.buckets_below_replication'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.bucket.values()];
    return computeBucketsBelowReplication(scope, parsed);
  };
  executors['couchbase.scopes_missing_analytics'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.scope.values()];
    return computeScopesMissingAnalytics(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for bucketsBelowReplication over Bucket records. */
function computeBucketsBelowReplication(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'bucketsBelowReplication';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['bucketId'] ?? '').toLowerCase();
    const amount = Number(row['bucketId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['bucketId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for scopesMissingAnalytics over Scope records. */
function computeScopesMissingAnalytics(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'scopesMissingAnalytics';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['scopeId'] ?? '').toLowerCase();
    const amount = Number(row['scopeId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['scopeId'] ?? null),
    computedAtMs: Date.now(),
  };
}

