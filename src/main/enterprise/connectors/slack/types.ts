/**
 * SelfImpulse Enterprise Agent Platform — Connector: Slack
 *
 * Entity types, filters and validators for Slack.
 *
 * Category: Collaboration
 * Human approvals (HITL), escalations and document-heavy workflows in channels.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('slack.<tool>'). */
export const CONNECTOR_ID = 'slack';

/** Channel entity in Slack. */
export interface Channel {
  /** Channel id */
  channelId: string;
  /** Channel name */
  name: string;
  /** Private channel */
  isPrivate?: boolean;
  /** Members */
  memberCount?: number;
  /** Channel purpose */
  purpose?: string;
  /** Archived flag */
  archived?: boolean;
}

/** Message entity in Slack. */
export interface Message {
  /** Message ts */
  messageId: string;
  /** Channel */
  channelId: string;
  /** Author id [PII] */
  userId?: string;
  /** Message body */
  text?: string;
  /** Thread root */
  threadTs?: string;
  /** Reaction counts */
  reactions?: Readonly<Record<string, unknown>>;
  /** Attachment present */
  hasFile?: boolean;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Channel: [],
  Message: ['userId'],
};

/** Query filter for list operations. */
export interface SlackFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by channelId. */
  channelId?: string;
  /** Filter by name. */
  name?: string;
  /** Filter by isPrivate. */
  isPrivate?: boolean;
  /** Filter by memberCount. */
  memberCount?: number;
  /** Filter by purpose. */
  purpose?: string;
}

/** Validate a Channel payload before it is sent to Slack. */
export function validateChannel(value: Partial<Channel>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.channelId || typeof value.channelId !== 'string' || (value.channelId as string).length === 0) errors.push('channelId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.Channel as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Message payload before it is sent to Slack. */
export function validateMessage(value: Partial<Message>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.messageId || typeof value.messageId !== 'string' || (value.messageId as string).length === 0) errors.push('messageId is required (string)');
  if (!value.channelId || typeof value.channelId !== 'string' || (value.channelId as string).length === 0) errors.push('channelId is required (string)');
  const sensitive = SENSITIVE_FIELDS.Message as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

