/**
 * SelfImpulse Enterprise Agent Platform — Connector: IBM ContextForge
 *
 * Governed tool definitions (ToolSetEntry) for IBM ContextForge.
 *
 * Category: MCP Gateways
 * Context assembly gateway feeding agents governed enterprise context.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for IBM ContextForge. */
export function buildIbmContextforgeTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'ibmContextforge.context_source.list',
      name: 'List ContextSource',
      description: 'List ContextSource records from IBM ContextForge with query-time field projection.',
      requiredScopes: ['ibmContextforge:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, sourceId: { type: 'string', description: 'Source id' }, kind: { type: 'string', description: 'Source type' }, indexFreshnessMs: { type: 'number', description: 'Index age' }, rowLevelSecurity: { type: 'boolean', description: 'RLS enforced' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'ibmContextforge.context_source.get',
      name: 'Get ContextSource',
      description: 'Fetch one ContextSource from IBM ContextForge by id (field-level RBAC applies).',
      requiredScopes: ['ibmContextforge:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Source id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'ibmContextforge.assembly_recipe.list',
      name: 'List AssemblyRecipe',
      description: 'List AssemblyRecipe records from IBM ContextForge with query-time field projection.',
      requiredScopes: ['ibmContextforge:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, recipeId: { type: 'string', description: 'Recipe id' }, inputs: { type: 'string', description: 'Source list' }, maskingEnabled: { type: 'boolean', description: 'Pre-assembly mask' }, tokenBudget: { type: 'number', description: 'Context cap' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'ibmContextforge.assembly_recipe.get',
      name: 'Get AssemblyRecipe',
      description: 'Fetch one AssemblyRecipe from IBM ContextForge by id (field-level RBAC applies).',
      requiredScopes: ['ibmContextforge:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Recipe id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'ibmContextforge.sources_without_rls',
      name: 'SourcesWithoutRls',
      description: 'Run sources without rls over ContextSource data in IBM ContextForge; read-only analysis with query-time authorization.',
      requiredScopes: ['ibmContextforge:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'ibmContextforge.recipes_without_grounding',
      name: 'RecipesWithoutGrounding',
      description: 'Run recipes without grounding over AssemblyRecipe data in IBM ContextForge; read-only analysis with query-time authorization.',
      requiredScopes: ['ibmContextforge:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for IBM ContextForge entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'ContextSource':
      return ['fieldPolicy'];
    case 'AssemblyRecipe':
      return [];
    default:
      return [];
  }
}
