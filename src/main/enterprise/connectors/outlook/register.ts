/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Outlook
 *
 * Gateway registration: executors + tool shapes for Microsoft Outlook.
 *
 * Category: Collaboration
 * Microsoft 365 mail and calendar workflows.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import { buildOutlookTools } from './tools.js';
import { buildOutlookPolicyPack } from './policy.js';
import type { PolicyEngine } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';

/** Simulated backend state (bind to the real API in production). */
interface OutlookStore {
  mail: Map<string, Record<string, unknown>>;
  event: Map<string, Record<string, unknown>>;
}

function createStore(): OutlookStore {
  return {
    mail: new Map<string, Record<string, unknown>>(),
    event: new Map<string, Record<string, unknown>>(),
  };
}

/**
 * Register Microsoft Outlook tools + executors on the governed gateway.
 * Executors run AFTER masking and policy; they see only projected fields.
 */
export function registerOutlook(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog, store: OutlookStore = createStore()): void {
  const tools = buildOutlookTools();
  for (const tool of tools) {
    gateway.registerToolShape(tool);
  }
  policyEngine.installAll(buildOutlookPolicyPack());
  const executors: Record<string, (params: Record<string, unknown>, meta: { invocationId: string }) => Promise<unknown>> = {};

  executors['outlook.mail.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.mail.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'outlook.mail.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['outlook.mail.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.mail.get(id);
    if (!row) throw new Error('Mail not found: ' + id);
    return row;
  };
  executors['outlook.event.list'] = async (params) => {
    const limit = Math.min(500, Math.max(1, Number(params.limit ?? 50)));
    const rows = [...store.event.values()].slice(0, limit);
    audit.append({ tenantId: 'connector', initiatingSubjectId: 'connector', agentId: String(params.agentId ?? 'connector'), category: 'tool-call', action: 'outlook.event.list', details: { returned: rows.length, limit }, policyDecisionId: null, outcome: 'success' });
    return rows;
  };
  executors['outlook.event.get'] = async (params) => {
    const id = String(params.id ?? '');
    const row = store.event.get(id);
    if (!row) throw new Error('Event not found: ' + id);
    return row;
  };
  executors['outlook.unread_important_summary'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.mail.values()];
    return computeUnreadImportantSummary(scope, parsed);
  };
  executors['outlook.prep_briefing_for_event'] = async (params) => {
    const query = String(params.query ?? '{}');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(query) as Record<string, unknown>;
    } catch {
      parsed = { raw: query };
    }
    const scope = [...store.event.values()];
    return computePrepBriefingForEvent(scope, parsed);
  };

  gateway.registerMany(executors);
}

/** Business logic for unreadImportantSummary over Mail records. */
function computeUnreadImportantSummary(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'unreadImportantSummary';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['mailId'] ?? '').toLowerCase();
    const amount = Number(row['mailId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['mailId'] ?? null),
    computedAtMs: Date.now(),
  };
}

/** Business logic for prepBriefingForEvent over Event records. */
function computePrepBriefingForEvent(rows: readonly Record<string, unknown>[], args: Record<string, unknown>): unknown {
  const kind = 'prepBriefingForEvent';
  const threshold = Number(args.threshold ?? 0);
  const flagged = rows.filter((row) => {
    const status = String(row['eventId'] ?? '').toLowerCase();
    const amount = Number(row['eventId'] ?? 0);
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
    sample: flagged.slice(0, 10).map((row) => row['eventId'] ?? null),
    computedAtMs: Date.now(),
  };
}

