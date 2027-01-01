/**
 * SelfImpulse Enterprise Agent Platform — Connector: GitGuardian
 *
 * Governed tool definitions (ToolSetEntry) for GitGuardian.
 *
 * Category: Identity & NHI
 * Secret exposure detection and rotation for machine identities.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for GitGuardian. */
export function buildGitguardianTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'gitguardian.secret_incident.list',
      name: 'List SecretIncident',
      description: 'List SecretIncident records from GitGuardian with query-time field projection.',
      requiredScopes: ['gitguardian:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['credentials'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, incidentId: { type: 'string', description: 'Incident id' }, secretKind: { type: 'string', description: 'Detected secret type' }, repository: { type: 'string', description: 'Leaked in repo' }, commit: { type: 'string', description: 'Commit hash' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gitguardian.secret_incident.get',
      name: 'Get SecretIncident',
      description: 'Fetch one SecretIncident from GitGuardian by id (field-level RBAC applies).',
      requiredScopes: ['gitguardian:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['credentials'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Incident id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gitguardian.monitored_repo.list',
      name: 'List MonitoredRepo',
      description: 'List MonitoredRepo records from GitGuardian with query-time field projection.',
      requiredScopes: ['gitguardian:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, repoId: { type: 'string', description: 'Repo id' }, name: { type: 'string', description: 'Repo name' }, visibility: { type: 'string', description: 'Public/Private' }, branchCoverage: { type: 'number', description: 'Monitored branch %' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gitguardian.monitored_repo.get',
      name: 'Get MonitoredRepo',
      description: 'Fetch one MonitoredRepo from GitGuardian by id (field-level RBAC applies).',
      requiredScopes: ['gitguardian:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Repo id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gitguardian.valid_unrotated_secrets',
      name: 'ValidUnrotatedSecrets',
      description: 'Run valid unrotated secrets over SecretIncident data in GitGuardian; read-only analysis with query-time authorization.',
      requiredScopes: ['gitguardian:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['credentials'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'gitguardian.unscanned_repos',
      name: 'UnscannedRepos',
      description: 'Run unscanned repos over MonitoredRepo data in GitGuardian; read-only analysis with query-time authorization.',
      requiredScopes: ['gitguardian:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for GitGuardian entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'SecretIncident':
      return ['secretKind'];
    case 'MonitoredRepo':
      return [];
    default:
      return [];
  }
}
