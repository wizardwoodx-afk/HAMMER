/**
 * SelfImpulse Enterprise Agent Platform — Connector: Salesforce
 *
 * Governed tool definitions (ToolSetEntry) for Salesforce.
 *
 * Category: CRM & Revenue
 * Customer records and sales automation: lead triage, deal briefings, refunds, omnichannel customer resolution.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Salesforce. */
export function buildSalesforceTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'salesforce.lead.list',
      name: 'List Lead',
      description: 'List Lead records from Salesforce with query-time field projection.',
      requiredScopes: ['salesforce:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii', 'financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, leadId: { type: 'string', description: 'Salesforce Lead ID (18-char)' }, firstName: { type: 'string', description: 'First name' }, lastName: { type: 'string', description: 'Last name' }, email: { type: 'string', description: 'Primary email' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.lead.get',
      name: 'Get Lead',
      description: 'Fetch one Lead from Salesforce by id (field-level RBAC applies).',
      requiredScopes: ['salesforce:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii', 'financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Salesforce Lead ID (18-char)' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.opportunity.list',
      name: 'List Opportunity',
      description: 'List Opportunity records from Salesforce with query-time field projection.',
      requiredScopes: ['salesforce:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, opportunityId: { type: 'string', description: 'Opportunity ID' }, name: { type: 'string', description: 'Deal name' }, accountId: { type: 'string', description: 'Related account' }, stage: { type: 'string', description: 'Pipeline stage' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.opportunity.get',
      name: 'Get Opportunity',
      description: 'Fetch one Opportunity from Salesforce by id (field-level RBAC applies).',
      requiredScopes: ['salesforce:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Opportunity ID' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.case.list',
      name: 'List Case',
      description: 'List Case records from Salesforce with query-time field projection.',
      requiredScopes: ['salesforce:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, caseId: { type: 'string', description: 'Case number' }, subject: { type: 'string', description: 'Case subject' }, description: { type: 'string', description: 'Case body' }, status: { type: 'string', description: 'New / Working / Escalated' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.case.get',
      name: 'Get Case',
      description: 'Fetch one Case from Salesforce by id (field-level RBAC applies).',
      requiredScopes: ['salesforce:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Case number' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.account.list',
      name: 'List Account',
      description: 'List Account records from Salesforce with query-time field projection.',
      requiredScopes: ['salesforce:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, accountId: { type: 'string', description: 'Account ID' }, name: { type: 'string', description: 'Account name' }, industry: { type: 'string', description: 'Industry vertical' }, region: { type: 'string', description: 'Operating region' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.account.get',
      name: 'Get Account',
      description: 'Fetch one Account from Salesforce by id (field-level RBAC applies).',
      requiredScopes: ['salesforce:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Account ID' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.score_lead',
      name: 'ScoreLead',
      description: 'Run score lead over Lead data in Salesforce; read-only analysis with query-time authorization.',
      requiredScopes: ['salesforce:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii', 'financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.find_duplicate_leads',
      name: 'FindDuplicateLeads',
      description: 'Run find duplicate leads over Lead data in Salesforce; read-only analysis with query-time authorization.',
      requiredScopes: ['salesforce:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii', 'financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.build_deal_briefing',
      name: 'BuildDealBriefing',
      description: 'Run build deal briefing over Opportunity data in Salesforce; read-only analysis with query-time authorization.',
      requiredScopes: ['salesforce:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.forecast_by_stage',
      name: 'ForecastByStage',
      description: 'Run forecast by stage over Opportunity data in Salesforce; read-only analysis with query-time authorization.',
      requiredScopes: ['salesforce:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.resolve_within_entitlement',
      name: 'ResolveWithinEntitlement',
      description: 'Run resolve within entitlement over Case data in Salesforce; read-only analysis with query-time authorization.',
      requiredScopes: ['salesforce:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.escalation_candidates',
      name: 'EscalationCandidates',
      description: 'Run escalation candidates over Case data in Salesforce; read-only analysis with query-time authorization.',
      requiredScopes: ['salesforce:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'salesforce.accounts_at_renewal_risk',
      name: 'AccountsAtRenewalRisk',
      description: 'Run accounts at renewal risk over Account data in Salesforce; read-only analysis with query-time authorization.',
      requiredScopes: ['salesforce:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Salesforce entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Lead':
      return ['firstName', 'lastName', 'email', 'annualRevenue'];
    case 'Opportunity':
      return ['amount'];
    case 'Case':
      return ['contactId'];
    case 'Account':
      return ['arrUsd'];
    default:
      return [];
  }
}
