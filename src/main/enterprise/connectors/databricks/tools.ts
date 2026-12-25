/**
 * SelfImpulse Enterprise Agent Platform — Connector: Databricks
 *
 * Governed tool definitions (ToolSetEntry) for Databricks.
 *
 * Category: Data & Streaming
 * Lakehouse jobs, clusters, Unity Catalog governance.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Databricks. */
export function buildDatabricksTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'databricks.job.list',
      name: 'List Job',
      description: 'List Job records from Databricks with query-time field projection.',
      requiredScopes: ['databricks:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii', 'financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, jobId: { type: 'string', description: 'Job id' }, name: { type: 'string', description: 'Job name' }, schedule: { type: 'string', description: 'Cron schedule' }, lastRunState: { type: 'string', description: 'Run outcome' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'databricks.job.get',
      name: 'Get Job',
      description: 'Fetch one Job from Databricks by id (field-level RBAC applies).',
      requiredScopes: ['databricks:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii', 'financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Job id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'databricks.unity_catalog_grant.list',
      name: 'List UnityCatalogGrant',
      description: 'List UnityCatalogGrant records from Databricks with query-time field projection.',
      requiredScopes: ['databricks:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, grantId: { type: 'string', description: 'Grant id' }, principal: { type: 'string', description: 'Grantee' }, privilege: { type: 'string', description: 'Privilege' }, securable: { type: 'string', description: 'Object' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'databricks.unity_catalog_grant.get',
      name: 'Get UnityCatalogGrant',
      description: 'Fetch one UnityCatalogGrant from Databricks by id (field-level RBAC applies).',
      requiredScopes: ['databricks:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Grant id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'databricks.flaky_jobs',
      name: 'FlakyJobs',
      description: 'Run flaky jobs over Job data in Databricks; read-only analysis with query-time authorization.',
      requiredScopes: ['databricks:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii', 'financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'databricks.over_privileged_principals',
      name: 'OverPrivilegedPrincipals',
      description: 'Run over privileged principals over UnityCatalogGrant data in Databricks; read-only analysis with query-time authorization.',
      requiredScopes: ['databricks:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Databricks entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Job':
      return ['ownerEmail', 'costPerRunUsd'];
    case 'UnityCatalogGrant':
      return [];
    default:
      return [];
  }
}
