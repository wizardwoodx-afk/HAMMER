/**
 * SelfImpulse Enterprise Agent Platform — Connector: Gmail
 *
 * Entity types, filters and validators for Gmail.
 *
 * Category: Collaboration
 * Email-based workflows: approvals, customer responses, digest summarization.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('gmail.<tool>'). */
export const CONNECTOR_ID = 'gmail';

/** Message entity in Gmail. */
export interface Message {
  /** Gmail message id */
  messageId: string;
  /** Thread id */
  threadId?: string;
  /** Sender [PII] */
  from?: string;
  /** Recipients [PII] */
  to?: string;
  /** Subject line */
  subject?: string;
  /** Preview snippet */
  snippet?: string;
  /** Gmail labels */
  labels?: readonly string[];
  /** Received date */
  date?: string;
}

/** Draft entity in Gmail. */
export interface Draft {
  /** Draft id */
  draftId: string;
  /** Thread being answered */
  threadId?: string;
  /** Draft body (masked on read) */
  body?: string;
  /** Needs human approval before send */
  pendingApproval?: boolean;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Message: ['from', 'to'],
  Draft: [],
};

/** Query filter for list operations. */
export interface GmailFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by messageId. */
  messageId?: string;
  /** Filter by threadId. */
  threadId?: string;
  /** Filter by from. */
  from?: string;
  /** Filter by to. */
  to?: string;
  /** Filter by subject. */
  subject?: string;
}

/** Validate a Message payload before it is sent to Gmail. */
export function validateMessage(value: Partial<Message>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.messageId || typeof value.messageId !== 'string' || (value.messageId as string).length === 0) errors.push('messageId is required (string)');
  const sensitive = SENSITIVE_FIELDS.Message as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Draft payload before it is sent to Gmail. */
export function validateDraft(value: Partial<Draft>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.draftId || typeof value.draftId !== 'string' || (value.draftId as string).length === 0) errors.push('draftId is required (string)');
  const sensitive = SENSITIVE_FIELDS.Draft as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

