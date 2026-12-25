/**
 * SelfImpulse Enterprise Agent Platform — Connector: Modal Sandboxes
 *
 * Governed tool definitions (ToolSetEntry) for Modal Sandboxes.
 *
 * Category: Compute & Sandboxes
 * Safe code execution at scale with snapshotting.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Modal Sandboxes. */
export function buildModalTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'modal.modal_sandbox.list',
      name: 'List ModalSandbox',
      description: 'List ModalSandbox records from Modal Sandboxes with query-time field projection.',
      requiredScopes: ['modal:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, sandboxId: { type: 'string', description: 'Sandbox id' }, image: { type: 'string', description: 'Base image' }, coldStartMs: { type: 'number', description: 'Cold start' }, cpuLimit: { type: 'number', description: 'Cores' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'modal.modal_sandbox.get',
      name: 'Get ModalSandbox',
      description: 'Fetch one ModalSandbox from Modal Sandboxes by id (field-level RBAC applies).',
      requiredScopes: ['modal:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Sandbox id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'modal.execution.list',
      name: 'List Execution',
      description: 'List Execution records from Modal Sandboxes with query-time field projection.',
      requiredScopes: ['modal:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, executionId: { type: 'string', description: 'Execution id' }, sandboxId: { type: 'string', description: 'Sandbox' }, codeDigest: { type: 'string', description: 'Code hash' }, exitCode: { type: 'number', description: 'Exit' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'modal.execution.get',
      name: 'Get Execution',
      description: 'Fetch one Execution from Modal Sandboxes by id (field-level RBAC applies).',
      requiredScopes: ['modal:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Execution id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'modal.slow_cold_starts',
      name: 'SlowColdStarts',
      description: 'Run slow cold starts over ModalSandbox data in Modal Sandboxes; read-only analysis with query-time authorization.',
      requiredScopes: ['modal:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'modal.expensive_executions',
      name: 'ExpensiveExecutions',
      description: 'Run expensive executions over Execution data in Modal Sandboxes; read-only analysis with query-time authorization.',
      requiredScopes: ['modal:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Modal Sandboxes entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'ModalSandbox':
      return [];
    case 'Execution':
      return ['billedUsd'];
    default:
      return [];
  }
}
