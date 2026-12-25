/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Outlook
 *
 * Entity types, filters and validators for Microsoft Outlook.
 *
 * Category: Collaboration
 * Microsoft 365 mail and calendar workflows.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('outlook.<tool>'). */
export const CONNECTOR_ID = 'outlook';

/** Mail entity in Microsoft Outlook. */
export interface Mail {
  /** Message id */
  mailId: string;
  /** Subject */
  subject?: string;
  /** Sender [PII] */
  sender?: string;
  /** Received time */
  receivedAt?: string;
  /** Low/Normal/High */
  importance?: string;
  /** Outlook categories */
  categories?: readonly string[];
  /** Attachment flag */
  hasAttachments?: boolean;
}

/** Event entity in Microsoft Outlook. */
export interface Event {
  /** Event id */
  eventId: string;
  /** Event subject */
  subject: string;
  /** Start time */
  start?: string;
  /** End time */
  end?: string;
  /** Attendee list [PII] */
  attendees?: readonly string[];
  /** Join URL */
  onlineMeetingUrl?: string;
  /** Private notes */
  preparationNotes?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Mail: ['sender'],
  Event: ['attendees'],
};

/** Query filter for list operations. */
export interface OutlookFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by mailId. */
  mailId?: string;
  /** Filter by subject. */
  subject?: string;
  /** Filter by sender. */
  sender?: string;
  /** Filter by receivedAt. */
  receivedAt?: string;
  /** Filter by importance. */
  importance?: string;
}

/** Validate a Mail payload before it is sent to Microsoft Outlook. */
export function validateMail(value: Partial<Mail>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.mailId || typeof value.mailId !== 'string' || (value.mailId as string).length === 0) errors.push('mailId is required (string)');
  const sensitive = SENSITIVE_FIELDS.Mail as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Event payload before it is sent to Microsoft Outlook. */
export function validateEvent(value: Partial<Event>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.eventId || typeof value.eventId !== 'string' || (value.eventId as string).length === 0) errors.push('eventId is required (string)');
  if (!value.subject || typeof value.subject !== 'string' || (value.subject as string).length === 0) errors.push('subject is required (string)');
  const sensitive = SENSITIVE_FIELDS.Event as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

