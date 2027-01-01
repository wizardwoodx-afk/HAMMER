/**
 * SelfImpulse Enterprise Agent Platform — Connector: Workday
 *
 * Governed tool definitions (ToolSetEntry) for Workday.
 *
 * Category: HR & Legal
 * Onboarding/offboarding automation, position management, candidate screening support.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Workday. */
export function buildWorkdayTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'workday.worker.list',
      name: 'List Worker',
      description: 'List Worker records from Workday with query-time field projection.',
      requiredScopes: ['workday:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, workerId: { type: 'string', description: 'Worker id' }, legalName: { type: 'string', description: 'Legal name' }, email: { type: 'string', description: 'Work email' }, workerType: { type: 'string', description: 'Employee/Contractor' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'workday.worker.get',
      name: 'Get Worker',
      description: 'Fetch one Worker from Workday by id (field-level RBAC applies).',
      requiredScopes: ['workday:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Worker id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'workday.position.list',
      name: 'List Position',
      description: 'List Position records from Workday with query-time field projection.',
      requiredScopes: ['workday:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, positionId: { type: 'string', description: 'Position id' }, title: { type: 'string', description: 'Job title' }, jobFamily: { type: 'string', description: 'Job family' }, location: { type: 'string', description: 'Work location' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'workday.position.get',
      name: 'Get Position',
      description: 'Fetch one Position from Workday by id (field-level RBAC applies).',
      requiredScopes: ['workday:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Position id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'workday.offboarding_access_plan',
      name: 'OffboardingAccessPlan',
      description: 'Run offboarding access plan over Worker data in Workday; read-only analysis with query-time authorization.',
      requiredScopes: ['workday:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'workday.aging_requisitions',
      name: 'AgingRequisitions',
      description: 'Run aging requisitions over Position data in Workday; read-only analysis with query-time authorization.',
      requiredScopes: ['workday:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Workday entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Worker':
      return ['legalName', 'email', 'managerId'];
    case 'Position':
      return ['hiringManager'];
    default:
      return [];
  }
}
