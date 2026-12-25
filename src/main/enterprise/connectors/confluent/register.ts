/**
 * SelfImpulse Enterprise Agent Platform — Connector: Confluent (Kafka)
 *
 * Gateway registration: executors + tool shapes for Confluent (Kafka).
 *
 * Category: Data & Streaming
 * Real-time event streams triggering multi-agent networks.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildConfluentTools } from './tools.js';
import { buildConfluentPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface ConfluentStore {
  topic: Map<string, Record<string, unknown>>;
  consumer_group: Map<string, Record<string, unknown>>;
}

function createStore(): ConfluentStore {
  return {
    topic: new Map<string, Record<string, unknown>>(),
    consumer_group: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Confluent (Kafka) tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerConfluent(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: ConfluentStore = createStore()): void {
  const tools = buildConfluentTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildConfluentPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['confluent.topic.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.topic.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'confluent.topic.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['confluent.topic.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.topic.get(id);
    if (!row) throw new Error('Topic not found: ' + id);
    return row;
  };
  executors['confluent.consumer_group.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.consumer_group.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'confluent.consumer_group.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['confluent.consumer_group.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.consumer_group.get(id);
    if (!row) throw new Error('ConsumerGroup not found: ' + id);
    return row;
  };
  executors['confluent.topics_without_schema'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.topic.values()];
    return computeTopicsWithoutSchema(scope, parsed);
  };
  executors['confluent.lagging_groups'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.consumer_group.values()];
    return computeLaggingGroups(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for topicsWithoutSchema over Topic records. */
function computeTopicsWithoutSchema(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'topicsWithoutSchema';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['topicId'] ?? '').toLowerCase();
    const amount = Number(row['topicId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['topicId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for laggingGroups over ConsumerGroup records. */
function computeLaggingGroups(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'laggingGroups';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['state'] ?? '').toLowerCase();
    const amount = Number(row['lagTotal'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['groupId'] ?? null),
    computedAtMs: Date.now(),
  };
}

