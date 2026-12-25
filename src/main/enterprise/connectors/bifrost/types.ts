/**
 * SelfImpulse Enterprise Agent Platform — Connector: Bifrost
 *
 * Entity types, filters and validators for Bifrost.
 *
 * Category: MCP Gateways
 * High-throughput AI gateway with OBO passthrough and RBAC.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('bifrost.<tool>'). */
export const CONNECTOR_ID = 'bifrost';

/** BifrostRoute entity in Bifrost. */
export interface BifrostRoute {
  /** Route id */
  routeId: string;
  /** Target system */
  backend?: string;
  /** OBO enforced */
  passthroughIdentity?: boolean;
  /** Attached RBAC profile [CONFIDENTIAL] */
  rbacProfile?: string;
  /** Cap per min */
  rateLimit?: number;
  /** SIEM destination */
  auditStream?: string;
}

/** GatewayConfig entity in Bifrost. */
export interface GatewayConfig {
  /** Config id */
  configId: string;
  /** Concurrency cap */
  maxConcurrent?: number;
  /** Breaker trips at */
  circuitThreshold?: number;
  /** Minimum TLS */
  tlsMin?: string;
  /** FIPS crypto */
  fipsMode?: boolean;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  BifrostRoute: ['rbacProfile'],
  GatewayConfig: [],
};

/** Query filter for list operations. */
export interface BifrostFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by routeId. */
  routeId?: string;
  /** Filter by backend. */
  backend?: string;
  /** Filter by passthroughIdentity. */
  passthroughIdentity?: boolean;
  /** Filter by rbacProfile. */
  rbacProfile?: string;
  /** Filter by rateLimit. */
  rateLimit?: number;
}

/** Validate a BifrostRoute payload before it is sent to Bifrost. */
export function validateBifrostRoute(value: Partial<BifrostRoute>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.routeId || typeof value.routeId !== 'string' || (value.routeId as string).length === 0) errors.push('routeId is required (string)');
  const sensitive = SENSITIVE_FIELDS.BifrostRoute as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a GatewayConfig payload before it is sent to Bifrost. */
export function validateGatewayConfig(value: Partial<GatewayConfig>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.configId || typeof value.configId !== 'string' || (value.configId as string).length === 0) errors.push('configId is required (string)');
  const sensitive = SENSITIVE_FIELDS.GatewayConfig as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

