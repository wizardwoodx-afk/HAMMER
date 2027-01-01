/**
 * SelfImpulse Enterprise Agent Platform — Connector: CData Connect AI
 *
 * Entity types, filters and validators for CData Connect AI.
 *
 * Category: MCP Gateways
 * Governed MCP gateway: live enterprise sources without data replication.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('cdata.<tool>'). */
export const CONNECTOR_ID = 'cdata';

/** Connection entity in CData Connect AI. */
export interface Connection {
  /** Connection id */
  connectionId: string;
  /** Upstream system */
  sourceKind?: string;
  /** OBO/Service [CREDENTIALS] */
  authMode?: string;
  /** Must be false for governed */
  replicatesData?: boolean;
  /** Granted scope [CONFIDENTIAL] */
  scope?: readonly string[];
  /** Data region */
  residency?: string;
  /** Health status */
  health?: string;
}

/** VirtualTool entity in CData Connect AI. */
export interface VirtualTool {
  /** Virtual tool id */
  toolId: string;
  /** Backing connection */
  connectionId: string;
  /** Underlying query */
  sql?: string;
  /** Max rows */
  rowLimit?: number;
  /** Post-query masks */
  maskColumns?: readonly string[];
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Connection: ['authMode', 'scope'],
  VirtualTool: [],
};

/** Query filter for list operations. */
export interface CdataFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by connectionId. */
  connectionId?: string;
  /** Filter by sourceKind. */
  sourceKind?: string;
  /** Filter by authMode. */
  authMode?: string;
  /** Filter by replicatesData. */
  replicatesData?: boolean;
  /** Filter by scope. */
  scope?: readonly string[];
}

/** Validate a Connection payload before it is sent to CData Connect AI. */
export function validateConnection(value: Partial<Connection>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.connectionId || typeof value.connectionId !== 'string' || (value.connectionId as string).length === 0) errors.push('connectionId is required (string)');
  const sensitive = SENSITIVE_FIELDS.Connection as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a VirtualTool payload before it is sent to CData Connect AI. */
export function validateVirtualTool(value: Partial<VirtualTool>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.toolId || typeof value.toolId !== 'string' || (value.toolId as string).length === 0) errors.push('toolId is required (string)');
  if (!value.connectionId || typeof value.connectionId !== 'string' || (value.connectionId as string).length === 0) errors.push('connectionId is required (string)');
  const sensitive = SENSITIVE_FIELDS.VirtualTool as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

