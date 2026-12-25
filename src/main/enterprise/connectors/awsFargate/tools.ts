/**
 * SelfImpulse Enterprise Agent Platform — Connector: AWS ECS / Fargate
 *
 * Governed tool definitions (ToolSetEntry) for AWS ECS / Fargate.
 *
 * Category: Compute & Sandboxes
 * Containerized heavy MCP tool execution in isolated task definitions.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for AWS ECS / Fargate. */
export function buildAwsFargateTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'awsFargate.task_definition.list',
      name: 'List TaskDefinition',
      description: 'List TaskDefinition records from AWS ECS / Fargate with query-time field projection.',
      requiredScopes: ['awsFargate:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['credentials'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, taskDefId: { type: 'string', description: 'Task family:revision' }, cpuUnits: { type: 'number', description: 'CPU' }, memoryMb: { type: 'number', description: 'Memory' }, iamRole: { type: 'string', description: 'Task role' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'awsFargate.task_definition.get',
      name: 'Get TaskDefinition',
      description: 'Fetch one TaskDefinition from AWS ECS / Fargate by id (field-level RBAC applies).',
      requiredScopes: ['awsFargate:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['credentials'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Task family:revision' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'awsFargate.fargate_task.list',
      name: 'List FargateTask',
      description: 'List FargateTask records from AWS ECS / Fargate with query-time field projection.',
      requiredScopes: ['awsFargate:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, taskId: { type: 'string', description: 'Task id' }, status: { type: 'string', description: 'State' }, startedAt: { type: 'string', description: 'Start' }, stopCode: { type: 'string', description: 'Stop reason' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'awsFargate.fargate_task.get',
      name: 'Get FargateTask',
      description: 'Fetch one FargateTask from AWS ECS / Fargate by id (field-level RBAC applies).',
      requiredScopes: ['awsFargate:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Task id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'awsFargate.overprivileged_task_roles',
      name: 'OverprivilegedTaskRoles',
      description: 'Run overprivileged task roles over TaskDefinition data in AWS ECS / Fargate; read-only analysis with query-time authorization.',
      requiredScopes: ['awsFargate:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['credentials'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'awsFargate.orphaned_tasks',
      name: 'OrphanedTasks',
      description: 'Run orphaned tasks over FargateTask data in AWS ECS / Fargate; read-only analysis with query-time authorization.',
      requiredScopes: ['awsFargate:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for AWS ECS / Fargate entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'TaskDefinition':
      return ['secretsArn'];
    case 'FargateTask':
      return ['costUsd'];
    default:
      return [];
  }
}
