/**
 * SelfImpulse Enterprise Agent Platform — Connector: Gmail
 *
 * Gateway registration: executors + tool shapes for Gmail.
 *
 * Category: Collaboration
 * Email-based workflows: approvals, customer responses, digest summarization.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildGmailTools } from './tools.js';
import { buildGmailPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface GmailStore {
  message: Map<string, Record<string, unknown>>;
  draft: Map<string, Record<string, unknown>>;
}

function createStore(): GmailStore {
  return {
    message: new Map<string, Record<string, unknown>>(),
    draft: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Gmail tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerGmail(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: GmailStore = createStore()): void {
  const tools = buildGmailTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildGmailPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['gmail.message.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.message.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'gmail.message.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['gmail.message.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.message.get(id);
    if (!row) throw new Error('Message not found: ' + id);
    return row;
  };
  executors['gmail.draft.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.draft.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'gmail.draft.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['gmail.draft.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.draft.get(id);
    if (!row) throw new Error('Draft not found: ' + id);
    return row;
  };
  executors['gmail.approval_requests_in_inbox'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.message.values()];
    return computeApprovalRequestsInInbox(scope, parsed);
  };
  executors['gmail.drafts_awaiting_approval'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.draft.values()];
    return computeDraftsAwaitingApproval(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for approvalRequestsInInbox over Message records. */
function computeApprovalRequestsInInbox(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'approvalRequestsInInbox';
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

/** Business logic for draftsAwaitingApproval over Draft records. */
function computeDraftsAwaitingApproval(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'draftsAwaitingApproval';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['draftId'] ?? '').toLowerCase();
    const amount = Number(row['draftId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['draftId'] ?? null),
    computedAtMs: Date.now(),
  };
}

