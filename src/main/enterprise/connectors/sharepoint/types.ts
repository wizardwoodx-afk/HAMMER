/**
 * SelfImpulse Enterprise Agent Platform — Connector: SharePoint
 *
 * Entity types, filters and validators for SharePoint.
 *
 * Category: Collaboration
 * Intranet content and list workflows: sites, lists, documents.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('sharepoint.<tool>'). */
export const CONNECTOR_ID = 'sharepoint';

/** Site entity in SharePoint. */
export interface Site {
  /** Site id */
  siteId: string;
  /** Site URL */
  url: string;
  /** Site title */
  title?: string;
  /** Owning group */
  ownerGroup?: string;
  /** Purview label */
  sensitivityLabel?: string;
  /** Last activity */
  lastActivityAt?: string;
}

/** ListItem entity in SharePoint. */
export interface ListItem {
  /** Item id */
  itemId: string;
  /** List id */
  listId: string;
  /** Item title */
  title: string;
  /** List status column */
  status?: string;
  /** Assignee [PII] */
  assignedTo?: string;
  /** Due date */
  dueDate?: string;
  /** Attachment refs */
  attachments?: readonly string[];
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Site: [],
  ListItem: ['assignedTo'],
};

/** Query filter for list operations. */
export interface SharepointFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by siteId. */
  siteId?: string;
  /** Filter by url. */
  url?: string;
  /** Filter by title. */
  title?: string;
  /** Filter by ownerGroup. */
  ownerGroup?: string;
  /** Filter by sensitivityLabel. */
  sensitivityLabel?: string;
}

/** Validate a Site payload before it is sent to SharePoint. */
export function validateSite(value: Partial<Site>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.siteId || typeof value.siteId !== 'string' || (value.siteId as string).length === 0) errors.push('siteId is required (string)');
  if (!value.url || typeof value.url !== 'string' || (value.url as string).length === 0) errors.push('url is required (string)');
  const sensitive = SENSITIVE_FIELDS.Site as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a ListItem payload before it is sent to SharePoint. */
export function validateListItem(value: Partial<ListItem>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.itemId || typeof value.itemId !== 'string' || (value.itemId as string).length === 0) errors.push('itemId is required (string)');
  if (!value.listId || typeof value.listId !== 'string' || (value.listId as string).length === 0) errors.push('listId is required (string)');
  if (!value.title || typeof value.title !== 'string' || (value.title as string).length === 0) errors.push('title is required (string)');
  const sensitive = SENSITIVE_FIELDS.ListItem as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

