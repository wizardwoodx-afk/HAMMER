/**
 * SelfImpulse Enterprise Agent Platform — Connector: TrueFoundry
 *
 * Entity types, filters and validators for TrueFoundry.
 *
 * Category: MCP Gateways
 * Agent gateway for governed tool routing and audit trails.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('truefoundry.<tool>'). */
export const CONNECTOR_ID = 'truefoundry';

/** AgentService entity in TrueFoundry. */
export interface AgentService {
  /** Service id */
  serviceId: string;
  /** Service name */
  name: string;
  /** Connected MCP servers */
  toolSources?: readonly string[];
  /** Identity mode [CREDENTIALS] */
  authnMode?: string;
  /** Tenant scoping [CONFIDENTIAL] */
  allowedTenants?: readonly string[];
  /** Resource quota */
  quota?: Readonly<Record<string, unknown>>;
}

/** RouteMetric entity in TrueFoundry. */
export interface RouteMetric {
  /** Metric id */
  metricId: string;
  /** Tool */
  toolId?: string;
  /** Latency */
  p95LatencyMs?: number;
  /** Failure ratio */
  errorRate?: number;
  /** Volume */
  dailyCalls?: number;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  AgentService: ['authnMode', 'allowedTenants'],
  RouteMetric: [],
};

/** Query filter for list operations. */
export interface TruefoundryFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by serviceId. */
  serviceId?: string;
  /** Filter by name. */
  name?: string;
  /** Filter by toolSources. */
  toolSources?: readonly string[];
  /** Filter by authnMode. */
  authnMode?: string;
  /** Filter by allowedTenants. */
  allowedTenants?: readonly string[];
}

/** Validate a AgentService payload before it is sent to TrueFoundry. */
export function validateAgentService(value: Partial<AgentService>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.serviceId || typeof value.serviceId !== 'string' || (value.serviceId as string).length === 0) errors.push('serviceId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.AgentService as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a RouteMetric payload before it is sent to TrueFoundry. */
export function validateRouteMetric(value: Partial<RouteMetric>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.metricId || typeof value.metricId !== 'string' || (value.metricId as string).length === 0) errors.push('metricId is required (string)');
  const sensitive = SENSITIVE_FIELDS.RouteMetric as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

