/**
 * SelfImpulse Enterprise Agent Platform — Connector: DocuSign
 *
 * Entity types, filters and validators for DocuSign.
 *
 * Category: HR & Legal
 * Automated contract and compliance review: envelopes, templates, signing status.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('docusign.<tool>'). */
export const CONNECTOR_ID = 'docusign';

/** Envelope entity in DocuSign. */
export interface Envelope {
  /** Envelope id */
  envelopeId: string;
  /** Template used */
  templateId?: string;
  /** Signer list [PII] */
  signers?: readonly string[];
  /** Sent/Delivered/Completed/Voided */
  status?: string;
  /** Sent timestamp */
  sentAt?: string;
  /** Completed timestamp */
  completedAt?: string;
  /** Envelope expiry */
  expiryAt?: string;
  /** Envelope metadata */
  customFields?: Readonly<Record<string, unknown>>;
}

/** Template entity in DocuSign. */
export interface Template {
  /** Template id */
  templateId: string;
  /** Template name */
  name: string;
  /** Detected clause anchors */
  clauses?: readonly string[];
  /** Template version */
  version?: string;
  /** Modifier */
  lastModifiedBy?: string;
  /** Approved use cases */
  approvedFor?: readonly string[];
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Envelope: ['signers'],
  Template: [],
};

/** Query filter for list operations. */
export interface DocusignFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by envelopeId. */
  envelopeId?: string;
  /** Filter by templateId. */
  templateId?: string;
  /** Filter by signers. */
  signers?: readonly string[];
  /** Filter by status. */
  status?: string;
  /** Filter by sentAt. */
  sentAt?: string;
}

/** Validate a Envelope payload before it is sent to DocuSign. */
export function validateEnvelope(value: Partial<Envelope>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.envelopeId || typeof value.envelopeId !== 'string' || (value.envelopeId as string).length === 0) errors.push('envelopeId is required (string)');
  const sensitive = SENSITIVE_FIELDS.Envelope as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Template payload before it is sent to DocuSign. */
export function validateTemplate(value: Partial<Template>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.templateId || typeof value.templateId !== 'string' || (value.templateId as string).length === 0) errors.push('templateId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.Template as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

