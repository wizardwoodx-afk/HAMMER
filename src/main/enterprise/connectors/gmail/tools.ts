/**
 * SelfImpulse Enterprise Agent Platform — Connector: Gmail
 *
 * Governed tool definitions (ToolSetEntry) for Gmail.
 *
 * Category: Collaboration
 * Email-based workflows: approvals, customer responses, digest summarization.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Gmail. */
export function buildGmailTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'gmail.message.list',
      name: 'List Message',
      description: 'List Message records from Gmail with query-time field projection.',
      requiredScopes: ['gmail:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, messageId: { type: 'string', description: 'Gmail message id' }, threadId: { type: 'string', description: 'Thread id' }, from: { type: 'string', description: 'Sender' }, to: { type: 'string', description: 'Recipients' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gmail.message.get',
      name: 'Get Message',
      description: 'Fetch one Message from Gmail by id (field-level RBAC applies).',
      requiredScopes: ['gmail:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Gmail message id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gmail.draft.list',
      name: 'List Draft',
      description: 'List Draft records from Gmail with query-time field projection.',
      requiredScopes: ['gmail:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, draftId: { type: 'string', description: 'Draft id' }, threadId: { type: 'string', description: 'Thread being answered' }, body: { type: 'string', description: 'Draft body (masked on read)' }, pendingApproval: { type: 'boolean', description: 'Needs human approval before send' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gmail.draft.get',
      name: 'Get Draft',
      description: 'Fetch one Draft from Gmail by id (field-level RBAC applies).',
      requiredScopes: ['gmail:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Draft id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gmail.approval_requests_in_inbox',
      name: 'ApprovalRequestsInInbox',
      description: 'Run approval requests in inbox over Message data in Gmail; read-only analysis with query-time authorization.',
      requiredScopes: ['gmail:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gmail.drafts_awaiting_approval',
      name: 'DraftsAwaitingApproval',
      description: 'Run drafts awaiting approval over Draft data in Gmail; read-only analysis with query-time authorization.',
      requiredScopes: ['gmail:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Gmail entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Message':
      return ['from', 'to'];
    case 'Draft':
      return [];
    default:
      return [];
  }
}
