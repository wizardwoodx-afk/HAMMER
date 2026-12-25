/**
 * SelfImpulse Enterprise Agent Platform — Connector: Google Drive
 *
 * Entity types, filters and validators for Google Drive.
 *
 * Category: Collaboration
 * Document retrieval for agent context: files, folders, shared links.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('gdrive.<tool>'). */
export const CONNECTOR_ID = 'gdrive';

/** File entity in Google Drive. */
export interface File {
  /** File id */
  fileId: string;
  /** File name */
  name: string;
  /** MIME type */
  mimeType?: string;
  /** Owner accounts [PII] */
  owners?: readonly string[];
  /** Last modified */
  modifiedTime?: string;
  /** Size */
  sizeBytes?: number;
  /** Sharing scope: private/org/public */
  sharingScope?: string;
}

/** Folder entity in Google Drive. */
export interface Folder {
  /** Folder id */
  folderId: string;
  /** Folder name */
  name: string;
  /** Contained files */
  fileCount?: number;
  /** ACL entries */
  aclEntries?: readonly string[];
  /** Sensitivity label */
  sensitivity?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  File: ['owners'],
  Folder: [],
};

/** Query filter for list operations. */
export interface GdriveFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by fileId. */
  fileId?: string;
  /** Filter by name. */
  name?: string;
  /** Filter by mimeType. */
  mimeType?: string;
  /** Filter by owners. */
  owners?: readonly string[];
  /** Filter by modifiedTime. */
  modifiedTime?: string;
}

/** Validate a File payload before it is sent to Google Drive. */
export function validateFile(value: Partial<File>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.fileId || typeof value.fileId !== 'string' || (value.fileId as string).length === 0) errors.push('fileId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.File as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Folder payload before it is sent to Google Drive. */
export function validateFolder(value: Partial<Folder>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.folderId || typeof value.folderId !== 'string' || (value.folderId as string).length === 0) errors.push('folderId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.Folder as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

