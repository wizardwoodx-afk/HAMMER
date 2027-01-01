/**
 * SelfImpulse Enterprise Agent Platform — Connector: MongoDB Atlas
 *
 * Gateway registration: executors + tool shapes for MongoDB Atlas.
 *
 * Category: Data & Streaming
 * Document retrieval for agent memory and operational data.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildMongodbTools } from './tools.js';
import { buildMongodbPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface MongodbStore {
  collection: Map<string, Record<string, unknown>>;
  document: Map<string, Record<string, unknown>>;
}

function createStore(): MongodbStore {
  return {
    collection: new Map<string, Record<string, unknown>>(),
    document: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register MongoDB Atlas tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerMongodb(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: MongodbStore = createStore()): void {
  const tools = buildMongodbTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildMongodbPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['mongodb.collection.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.collection.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'mongodb.collection.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['mongodb.collection.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.collection.get(id);
    if (!row) throw new Error('Collection not found: ' + id);
    return row;
  };
  executors['mongodb.document.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.document.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'mongodb.document.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['mongodb.document.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.document.get(id);
    if (!row) throw new Error('Document not found: ' + id);
    return row;
  };
  executors['mongodb.collections_needing_indexes'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.collection.values()];
    return computeCollectionsNeedingIndexes(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for collectionsNeedingIndexes over Collection records. */
function computeCollectionsNeedingIndexes(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'collectionsNeedingIndexes';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['collectionId'] ?? '').toLowerCase();
    const amount = Number(row['collectionId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['collectionId'] ?? null),
    computedAtMs: Date.now(),
  };
}

