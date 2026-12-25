/**
 * SelfImpulse Enterprise Agent Platform — Connector: Slack
 *
 * Governed tool definitions (ToolSetEntry) for Slack.
 *
 * Category: Collaboration
 * Human approvals (HITL), escalations and document-heavy workflows in channels.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Slack. */
export function buildSlackTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'slack.channel.list',
      name: 'List Channel',
      description: 'List Channel records from Slack with query-time field projection.',
      requiredScopes: ['slack:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, channelId: { type: 'string', description: 'Channel id' }, name: { type: 'string', description: 'Channel name' }, isPrivate: { type: 'boolean', description: 'Private channel' }, memberCount: { type: 'number', description: 'Members' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'slack.channel.get',
      name: 'Get Channel',
      description: 'Fetch one Channel from Slack by id (field-level RBAC applies).',
      requiredScopes: ['slack:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Channel id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'slack.message.list',
      name: 'List Message',
      description: 'List Message records from Slack with query-time field projection.',
      requiredScopes: ['slack:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, messageId: { type: 'string', description: 'Message ts' }, channelId: { type: 'string', description: 'Channel' }, userId: { type: 'string', description: 'Author id' }, text: { type: 'string', description: 'Message body' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'slack.message.get',
      name: 'Get Message',
      description: 'Fetch one Message from Slack by id (field-level RBAC applies).',
      requiredScopes: ['slack:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Message ts' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'slack.find_approval_channel',
      name: 'FindApprovalChannel',
      description: 'Run find approval channel over Channel data in Slack; read-only analysis with query-time authorization.',
      requiredScopes: ['slack:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'slack.find_approval_reactions',
      name: 'FindApprovalReactions',
      description: 'Run find approval reactions over Message data in Slack; read-only analysis with query-time authorization.',
      requiredScopes: ['slack:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Slack entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Channel':
      return [];
    case 'Message':
      return ['userId'];
    default:
      return [];
  }
}
