/**
 * SelfImpulse Enterprise Agent Platform — Connector: IBM ContextForge
 *
 * Entity types, filters and validators for IBM ContextForge.
 *
 * Category: MCP Gateways
 * Context assembly gateway feeding agents governed enterprise context.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('ibmContextforge.<tool>'). */
export const CONNECTOR_ID = 'ibmContextforge';

/** ContextSource entity in IBM ContextForge. */
export interface ContextSource {
  /** Source id */
  sourceId: string;
  /** Source type */
  kind?: string;
  /** Index age */
  indexFreshnessMs?: number;
  /** RLS enforced */
  rowLevelSecurity?: boolean;
  /** Field projection [CONFIDENTIAL] */
  fieldPolicy?: string;
}

/** AssemblyRecipe entity in IBM ContextForge. */
export interface AssemblyRecipe {
  /** Recipe id */
  recipeId: string;
  /** Source list */
  inputs?: readonly string[];
  /** Pre-assembly mask */
  maskingEnabled?: boolean;
  /** Context cap */
  tokenBudget?: number;
  /** Citations required */
  groundingRequired?: boolean;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  ContextSource: ['fieldPolicy'],
  AssemblyRecipe: [],
};

/** Query filter for list operations. */
export interface IbmContextforgeFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by sourceId. */
  sourceId?: string;
  /** Filter by kind. */
  kind?: string;
  /** Filter by indexFreshnessMs. */
  indexFreshnessMs?: number;
  /** Filter by rowLevelSecurity. */
  rowLevelSecurity?: boolean;
  /** Filter by fieldPolicy. */
  fieldPolicy?: string;
}

/** Validate a ContextSource payload before it is sent to IBM ContextForge. */
export function validateContextSource(value: Partial<ContextSource>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.sourceId || typeof value.sourceId !== 'string' || (value.sourceId as string).length === 0) errors.push('sourceId is required (string)');
  const sensitive = SENSITIVE_FIELDS.ContextSource as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a AssemblyRecipe payload before it is sent to IBM ContextForge. */
export function validateAssemblyRecipe(value: Partial<AssemblyRecipe>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.recipeId || typeof value.recipeId !== 'string' || (value.recipeId as string).length === 0) errors.push('recipeId is required (string)');
  const sensitive = SENSITIVE_FIELDS.AssemblyRecipe as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

