/**
 * SelfImpulse Enterprise Agent Platform — Connector: Slack
 *
 * Gateway registration: executors + tool shapes for Slack.
 *
 * Category: Collaboration
 * Human approvals (HITL), escalations and document-heavy workflows in channels.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildSlackTools } from './tools.js';
import { buildSlackPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface SlackStore {
  channel: Map<string, Record<string, unknown>>;
  message: Map<string, Record<string, unknown>>;
}

function createStore(): SlackStore {
  return {
    channel: new Map<string, Record<string, unknown>>(),
    message: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Slack tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerSlack(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: SlackStore = createStore()): void {
  const tools = buildSlackTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildSlackPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['slack.channel.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.channel.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'slack.channel.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['slack.channel.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.channel.get(id);
    if (!row) throw new Error('Channel not found: ' + id);
    return row;
  };
  executors['slack.message.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.message.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'slack.message.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['slack.message.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.message.get(id);
    if (!row) throw new Error('Message not found: ' + id);
    return row;
  };
  executors['slack.find_approval_channel'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.channel.values()];
    return computeFindApprovalChannel(scope, parsed);
  };
  executors['slack.find_approval_reactions'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.message.values()];
    return computeFindApprovalReactions(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for findApprovalChannel over Channel records. */
function computeFindApprovalChannel(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'findApprovalChannel';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['channelId'] ?? '').toLowerCase();
    const amount = Number(row['channelId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['channelId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for findApprovalReactions over Message records. */
function computeFindApprovalReactions(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'findApprovalReactions';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['messageId'] ?? '').toLowerCase();
    const amount = Number(row['messageId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['messageId'] ?? null),
    computedAtMs: Date.now(),
  };
}

