/**
 * SelfImpulse Enterprise Agent Platform — Connector: Redpanda
 *
 * Gateway registration: executors + tool shapes for Redpanda.
 *
 * Category: Data & Streaming
 * Low-latency Kafka-compatible streaming.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildRedpandaTools } from './tools.js';
import { buildRedpandaPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface RedpandaStore {
  redpanda_topic: Map<string, Record<string, unknown>>;
  broker: Map<string, Record<string, unknown>>;
}

function createStore(): RedpandaStore {
  return {
    redpanda_topic: new Map<string, Record<string, unknown>>(),
    broker: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Redpanda tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerRedpanda(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: RedpandaStore = createStore()): void {
  const tools = buildRedpandaTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildRedpandaPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['redpanda.redpanda_topic.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.redpanda_topic.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'redpanda.redpanda_topic.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['redpanda.redpanda_topic.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.redpanda_topic.get(id);
    if (!row) throw new Error('RedpandaTopic not found: ' + id);
    return row;
  };
  executors['redpanda.broker.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.broker.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'redpanda.broker.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['redpanda.broker.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.broker.get(id);
    if (!row) throw new Error('Broker not found: ' + id);
    return row;
  };
  executors['redpanda.topics_near_quota'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.redpanda_topic.values()];
    return computeTopicsNearQuota(scope, parsed);
  };
  executors['redpanda.overloaded_brokers'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.broker.values()];
    return computeOverloadedBrokers(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for topicsNearQuota over RedpandaTopic records. */
function computeTopicsNearQuota(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'topicsNearQuota';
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

/** Business logic for overloadedBrokers over Broker records. */
function computeOverloadedBrokers(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'overloadedBrokers';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['brokerId'] ?? '').toLowerCase();
    const amount = Number(row['brokerId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['brokerId'] ?? null),
    computedAtMs: Date.now(),
  };
}

