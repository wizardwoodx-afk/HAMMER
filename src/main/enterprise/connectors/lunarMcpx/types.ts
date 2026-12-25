/**
 * SelfImpulse Enterprise Agent Platform — Connector: Lunar.dev MCPX
 *
 * Entity types, filters and validators for Lunar.dev MCPX.
 *
 * Category: MCP Gateways
 * MCP traffic management: rate limits, quotas, abuse detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('lunarMcpx.<tool>'). */
export const CONNECTOR_ID = 'lunarMcpx';

/** TrafficPolicy entity in Lunar.dev MCPX. */
export interface TrafficPolicy {
  /** Policy id */
  policyId: string;
  /** Applies to */
  toolPattern?: string;
  /** Daily quota */
  quotaPerDay?: number;
  /** Burst size */
  burst?: number;
  /** Anomaly rules */
  abuseDetection?: boolean;
}

/** AbuseSignal entity in Lunar.dev MCPX. */
export interface AbuseSignal {
  /** Signal id */
  signalId: string;
  /** Offending agent */
  agentId: string;
  /** Detected pattern [CONFIDENTIAL] */
  pattern?: string;
  /** Start */
  firstSeen?: string;
  /** Count */
  occurrences?: number;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  TrafficPolicy: [],
  AbuseSignal: ['pattern'],
};

/** Query filter for list operations. */
export interface LunarMcpxFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by policyId. */
  policyId?: string;
  /** Filter by toolPattern. */
  toolPattern?: string;
  /** Filter by quotaPerDay. */
  quotaPerDay?: number;
  /** Filter by burst. */
  burst?: number;
  /** Filter by abuseDetection. */
  abuseDetection?: boolean;
}

/** Validate a TrafficPolicy payload before it is sent to Lunar.dev MCPX. */
export function validateTrafficPolicy(value: Partial<TrafficPolicy>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.policyId || typeof value.policyId !== 'string' || (value.policyId as string).length === 0) errors.push('policyId is required (string)');
  const sensitive = SENSITIVE_FIELDS.TrafficPolicy as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a AbuseSignal payload before it is sent to Lunar.dev MCPX. */
export function validateAbuseSignal(value: Partial<AbuseSignal>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.signalId || typeof value.signalId !== 'string' || (value.signalId as string).length === 0) errors.push('signalId is required (string)');
  if (!value.agentId || typeof value.agentId !== 'string' || (value.agentId as string).length === 0) errors.push('agentId is required (string)');
  const sensitive = SENSITIVE_FIELDS.AbuseSignal as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

