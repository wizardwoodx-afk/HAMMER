/**
 * SelfImpulse Enterprise Agent Platform — Connector: MintMCP
 *
 * Entity types, filters and validators for MintMCP.
 *
 * Category: MCP Gateways
 * MCP server management gateway with per-tool policy enforcement.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('mintmcp.<tool>'). */
export const CONNECTOR_ID = 'mintmcp';

/** McpServer entity in MintMCP. */
export interface McpServer {
  /** Server id */
  serverId: string;
  /** Server name */
  name: string;
  /** stdio/http/sse */
  transport?: string;
  /** Exposed tools */
  toolCount?: number;
  /** Gated tools [CONFIDENTIAL] */
  requiresApproval?: readonly string[];
  /** Audit date */
  lastAudit?: string;
}

/** ToolInvocationPolicy entity in MintMCP. */
export interface ToolInvocationPolicy {
  /** Policy id */
  policyId: string;
  /** Tool glob */
  toolPattern?: string;
  /** Rate cap */
  ratePerMinute?: number;
  /** Required tier */
  approvalTier?: string;
  /** Audit detail */
  logLevel?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  McpServer: ['requiresApproval'],
  ToolInvocationPolicy: [],
};

/** Query filter for list operations. */
export interface MintmcpFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by serverId. */
  serverId?: string;
  /** Filter by name. */
  name?: string;
  /** Filter by transport. */
  transport?: string;
  /** Filter by toolCount. */
  toolCount?: number;
  /** Filter by requiresApproval. */
  requiresApproval?: readonly string[];
}

/** Validate a McpServer payload before it is sent to MintMCP. */
export function validateMcpServer(value: Partial<McpServer>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.serverId || typeof value.serverId !== 'string' || (value.serverId as string).length === 0) errors.push('serverId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.McpServer as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a ToolInvocationPolicy payload before it is sent to MintMCP. */
export function validateToolInvocationPolicy(value: Partial<ToolInvocationPolicy>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.policyId || typeof value.policyId !== 'string' || (value.policyId as string).length === 0) errors.push('policyId is required (string)');
  const sensitive = SENSITIVE_FIELDS.ToolInvocationPolicy as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

