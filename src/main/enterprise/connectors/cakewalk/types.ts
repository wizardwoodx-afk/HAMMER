/**
 * SelfImpulse Enterprise Agent Platform — Connector: Cakewalk (agent access governance)
 *
 * Entity types, filters and validators for Cakewalk (agent access governance).
 *
 * Category: Identity & NHI
 * Agent access governance: agent-to-app authorization policies and anomaly detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('cakewalk.<tool>'). */
export const CONNECTOR_ID = 'cakewalk';

/** AgentPolicy entity in Cakewalk (agent access governance). */
export interface AgentPolicy {
  /** Policy id */
  policyId: string;
  /** Governing agent */
  agentName: string;
  /** Permitted actions [CONFIDENTIAL] */
  allowedActions?: readonly string[];
  /** Denied actions [CONFIDENTIAL] */
  deniedActions?: readonly string[];
  /** Alerts raised */
  anomalyAlerts?: number;
  /** Enabled */
  active?: boolean;
}

/** AccessEvent entity in Cakewalk (agent access governance). */
export interface AccessEvent {
  /** Event id */
  eventId: string;
  /** Acting agent */
  agentName: string;
  /** Action attempted */
  action?: string;
  /** Allow/Deny */
  decision?: string;
  /** Event time */
  timestamp?: string;
  /** Risk score */
  riskScore?: number;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  AgentPolicy: ['allowedActions', 'deniedActions'],
  AccessEvent: [],
};

/** Query filter for list operations. */
export interface CakewalkFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by policyId. */
  policyId?: string;
  /** Filter by agentName. */
  agentName?: string;
  /** Filter by allowedActions. */
  allowedActions?: readonly string[];
  /** Filter by deniedActions. */
  deniedActions?: readonly string[];
  /** Filter by anomalyAlerts. */
  anomalyAlerts?: number;
}

/** Validate a AgentPolicy payload before it is sent to Cakewalk (agent access governance). */
export function validateAgentPolicy(value: Partial<AgentPolicy>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.policyId || typeof value.policyId !== 'string' || (value.policyId as string).length === 0) errors.push('policyId is required (string)');
  if (!value.agentName || typeof value.agentName !== 'string' || (value.agentName as string).length === 0) errors.push('agentName is required (string)');
  const sensitive = SENSITIVE_FIELDS.AgentPolicy as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a AccessEvent payload before it is sent to Cakewalk (agent access governance). */
export function validateAccessEvent(value: Partial<AccessEvent>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.eventId || typeof value.eventId !== 'string' || (value.eventId as string).length === 0) errors.push('eventId is required (string)');
  if (!value.agentName || typeof value.agentName !== 'string' || (value.agentName as string).length === 0) errors.push('agentName is required (string)');
  const sensitive = SENSITIVE_FIELDS.AccessEvent as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

