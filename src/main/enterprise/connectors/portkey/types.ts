/**
 * SelfImpulse Enterprise Agent Platform — Connector: Portkey
 *
 * Entity types, filters and validators for Portkey.
 *
 * Category: MCP Gateways
 * AI gateway: caching, fallbacks, guardrails, per-tool observability.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('portkey.<tool>'). */
export const CONNECTOR_ID = 'portkey';

/** PortkeyRoute entity in Portkey. */
export interface PortkeyRoute {
  /** Route id */
  routeId: string;
  /** Model or tool */
  upstream?: string;
  /** Ordered fallbacks */
  fallbacks?: readonly string[];
  /** Semantic/exact/off */
  cacheMode?: string;
  /** Attached guardrail ids [CONFIDENTIAL] */
  guardrails?: readonly string[];
}

/** CacheEntry entity in Portkey. */
export interface CacheEntry {
  /** Entry id */
  cacheId: string;
  /** Semantic key */
  semanticKey?: string;
  /** Hit count */
  hits?: number;
  /** Savings [FINANCIAL] */
  savedUsd?: number;
  /** PII risk flag */
  containsPii?: boolean;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  PortkeyRoute: ['guardrails'],
  CacheEntry: ['savedUsd'],
};

/** Query filter for list operations. */
export interface PortkeyFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by routeId. */
  routeId?: string;
  /** Filter by upstream. */
  upstream?: string;
  /** Filter by fallbacks. */
  fallbacks?: readonly string[];
  /** Filter by cacheMode. */
  cacheMode?: string;
  /** Filter by guardrails. */
  guardrails?: readonly string[];
}

/** Validate a PortkeyRoute payload before it is sent to Portkey. */
export function validatePortkeyRoute(value: Partial<PortkeyRoute>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.routeId || typeof value.routeId !== 'string' || (value.routeId as string).length === 0) errors.push('routeId is required (string)');
  const sensitive = SENSITIVE_FIELDS.PortkeyRoute as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a CacheEntry payload before it is sent to Portkey. */
export function validateCacheEntry(value: Partial<CacheEntry>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.cacheId || typeof value.cacheId !== 'string' || (value.cacheId as string).length === 0) errors.push('cacheId is required (string)');
  const sensitive = SENSITIVE_FIELDS.CacheEntry as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

