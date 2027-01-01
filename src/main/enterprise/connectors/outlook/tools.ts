/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Outlook
 *
 * Governed tool definitions (ToolSetEntry) for Microsoft Outlook.
 *
 * Category: Collaboration
 * Microsoft 365 mail and calendar workflows.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Microsoft Outlook. */
export function buildOutlookTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'outlook.mail.list',
      name: 'List Mail',
      description: 'List Mail records from Microsoft Outlook with query-time field projection.',
      requiredScopes: ['outlook:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, mailId: { type: 'string', description: 'Message id' }, subject: { type: 'string', description: 'Subject' }, sender: { type: 'string', description: 'Sender' }, receivedAt: { type: 'string', description: 'Received time' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'outlook.mail.get',
      name: 'Get Mail',
      description: 'Fetch one Mail from Microsoft Outlook by id (field-level RBAC applies).',
      requiredScopes: ['outlook:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Message id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'outlook.event.list',
      name: 'List Event',
      description: 'List Event records from Microsoft Outlook with query-time field projection.',
      requiredScopes: ['outlook:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, eventId: { type: 'string', description: 'Event id' }, subject: { type: 'string', description: 'Event subject' }, start: { type: 'string', description: 'Start time' }, end: { type: 'string', description: 'End time' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'outlook.event.get',
      name: 'Get Event',
      description: 'Fetch one Event from Microsoft Outlook by id (field-level RBAC applies).',
      requiredScopes: ['outlook:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Event id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'outlook.unread_important_summary',
      name: 'UnreadImportantSummary',
      description: 'Run unread important summary over Mail data in Microsoft Outlook; read-only analysis with query-time authorization.',
      requiredScopes: ['outlook:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'outlook.prep_briefing_for_event',
      name: 'PrepBriefingForEvent',
      description: 'Run prep briefing for event over Event data in Microsoft Outlook; read-only analysis with query-time authorization.',
      requiredScopes: ['outlook:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Microsoft Outlook entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Mail':
      return ['sender'];
    case 'Event':
      return ['attendees'];
    default:
      return [];
  }
}
