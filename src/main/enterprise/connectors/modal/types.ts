/**
 * SelfImpulse Enterprise Agent Platform — Connector: Modal Sandboxes
 *
 * Entity types, filters and validators for Modal Sandboxes.
 *
 * Category: Compute & Sandboxes
 * Safe code execution at scale with snapshotting.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('modal.<tool>'). */
export const CONNECTOR_ID = 'modal';

/** ModalSandbox entity in Modal Sandboxes. */
export interface ModalSandbox {
  /** Sandbox id */
  sandboxId: string;
  /** Base image */
  image?: string;
  /** Cold start */
  coldStartMs?: number;
  /** Cores */
  cpuLimit?: number;
  /** RAM */
  memoryMb?: number;
  /** Egress mode */
  networkPolicy?: string;
  /** Snapshot count */
  snapshots?: number;
}

/** Execution entity in Modal Sandboxes. */
export interface Execution {
  /** Execution id */
  executionId: string;
  /** Sandbox */
  sandboxId: string;
  /** Code hash */
  codeDigest?: string;
  /** Exit */
  exitCode?: number;
  /** Runtime */
  durationMs?: number;
  /** Cost [FINANCIAL] */
  billedUsd?: number;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  ModalSandbox: [],
  Execution: ['billedUsd'],
};

/** Query filter for list operations. */
export interface ModalFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by sandboxId. */
  sandboxId?: string;
  /** Filter by image. */
  image?: string;
  /** Filter by coldStartMs. */
  coldStartMs?: number;
  /** Filter by cpuLimit. */
  cpuLimit?: number;
  /** Filter by memoryMb. */
  memoryMb?: number;
}

/** Validate a ModalSandbox payload before it is sent to Modal Sandboxes. */
export function validateModalSandbox(value: Partial<ModalSandbox>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.sandboxId || typeof value.sandboxId !== 'string' || (value.sandboxId as string).length === 0) errors.push('sandboxId is required (string)');
  const sensitive = SENSITIVE_FIELDS.ModalSandbox as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Execution payload before it is sent to Modal Sandboxes. */
export function validateExecution(value: Partial<Execution>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.executionId || typeof value.executionId !== 'string' || (value.executionId as string).length === 0) errors.push('executionId is required (string)');
  if (!value.sandboxId || typeof value.sandboxId !== 'string' || (value.sandboxId as string).length === 0) errors.push('sandboxId is required (string)');
  const sensitive = SENSITIVE_FIELDS.Execution as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

