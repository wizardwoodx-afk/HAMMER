/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Fabric
 *
 * Entity types, filters and validators for Microsoft Fabric.
 *
 * Category: Data & Streaming
 * OneLake data items, capacity usage, workspaces.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('msFabric.<tool>'). */
export const CONNECTOR_ID = 'msFabric';

/** Workspace entity in Microsoft Fabric. */
export interface Workspace {
  /** Workspace id */
  workspaceId: string;
  /** Workspace name */
  name: string;
  /** Assigned capacity */
  capacityUnits?: string;
  /** Data domain */
  domain?: string;
  /** Purview label */
  sensitivityLabel?: string;
  /** Item count */
  itemQuota?: number;
}

/** DataItem entity in Microsoft Fabric. */
export interface DataItem {
  /** Item id */
  itemId: string;
  /** Lakehouse/Warehouse/Notebook */
  type?: string;
  /** Parent workspace */
  workspaceId: string;
  /** SQL endpoint */
  endpoint?: string;
  /** Refresh time */
  lastRefreshed?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Workspace: [],
  DataItem: [],
};

/** Query filter for list operations. */
export interface MsFabricFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by workspaceId. */
  workspaceId?: string;
  /** Filter by name. */
  name?: string;
  /** Filter by capacityUnits. */
  capacityUnits?: string;
  /** Filter by domain. */
  domain?: string;
  /** Filter by sensitivityLabel. */
  sensitivityLabel?: string;
}

/** Validate a Workspace payload before it is sent to Microsoft Fabric. */
export function validateWorkspace(value: Partial<Workspace>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.workspaceId || typeof value.workspaceId !== 'string' || (value.workspaceId as string).length === 0) errors.push('workspaceId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.Workspace as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a DataItem payload before it is sent to Microsoft Fabric. */
export function validateDataItem(value: Partial<DataItem>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.itemId || typeof value.itemId !== 'string' || (value.itemId as string).length === 0) errors.push('itemId is required (string)');
  if (!value.workspaceId || typeof value.workspaceId !== 'string' || (value.workspaceId as string).length === 0) errors.push('workspaceId is required (string)');
  const sensitive = SENSITIVE_FIELDS.DataItem as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

