/**
 * SelfImpulse Enterprise Agent Platform
 * src/compliance/erasure.ts
 *
 * Erasure request bookkeeping (GDPR Art. 17 / CCPA requests). The ledger is
 * the durable record of WHAT was asked, for WHICH subject reference, over
 * WHICH retention classes, and HOW it ended: the actual deletion is done by
 * the store adapters (see the enterprise erasure registry / pipeline), and
 * this ledger is the audit trail that ties a request to its outcome.
 *
 * Rules enforced here:
 *   - The subject is a pseudonymous reference, never raw personal data.
 *   - Requests are immutable snapshots; a transition replaces the record.
 *   - Terminal states are final: completing the same outcome twice is an
 *     idempotent retry, but a conflicting outcome is an error, not an
 *     overwrite that would rewrite history.
 */

import { ComplianceError } from './errors.js';
import { RETENTION_CLASSES, type RetentionClass } from './retention.js';

export type ErasureStatus = 'pending' | 'completed' | 'partial';

/** The outcomes that end a request. */
export type ErasureTerminalStatus = Exclude<ErasureStatus, 'pending'>;

export interface ErasureRequest {
  readonly id: string;
  /** Pseudonymous subject reference (a hash or opaque id, never raw PII). */
  readonly subjectRef: string;
  readonly requestedAt: number;
  /** Retention classes the request covers. */
  readonly scope: readonly RetentionClass[];
  readonly status: ErasureStatus;
  readonly completedAt?: number;
  /** Context recorded when the request was filed. */
  readonly note?: string;
  /** Context recorded when the request was resolved. */
  readonly resolution?: string;
}

export interface FileErasureOptions {
  now?: number;
  note?: string;
}

export interface CompleteErasureOptions {
  now?: number;
  resolution?: string;
}

export interface ErasureStats {
  readonly total: number;
  readonly pending: number;
  readonly completed: number;
  readonly partial: number;
}

function assertEpoch(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ComplianceError('erasure-invalid-request', 'timestamp must be a non-negative safe integer', {
      field,
    });
  }
}

/**
 * In-memory erasure request ledger. Entries survive only as long as the
 * owning process; persistence (if any) belongs to the store that embeds it.
 */
export class ErasureLedger {
  private requests: readonly ErasureRequest[] = [];
  private sequence = 0;
  private readonly clock: () => number;

  constructor(now: () => number = Date.now) {
    this.clock = now;
  }

  /**
   * File a new erasure request. `subjectRef` is an opaque reference (use the
   * privacy helper `subjectReference()` to derive one from a subject id and
   * a key) and `scope` lists the retention classes to erase.
   */
  file(subjectRef: string, scope: readonly RetentionClass[], options: FileErasureOptions = {}): ErasureRequest {
    if (typeof subjectRef !== 'string' || subjectRef.trim().length === 0) {
      throw new ComplianceError('erasure-invalid-request', 'subjectRef must be a non-empty string', {
        field: 'subjectRef',
      });
    }
    if (!Array.isArray(scope) || scope.length === 0) {
      throw new ComplianceError('erasure-invalid-request', 'scope must list at least one retention class', {
        field: 'scope',
      });
    }
    const seen = new Set<RetentionClass>();
    for (const klass of scope) {
      if (!(RETENTION_CLASSES as readonly string[]).includes(klass)) {
        throw new ComplianceError('erasure-invalid-request', 'scope contains an unknown retention class', {
          field: 'scope',
          klass,
        });
      }
      if (seen.has(klass)) {
        throw new ComplianceError('erasure-invalid-request', 'scope contains a duplicate retention class', {
          field: 'scope',
          klass,
        });
      }
      seen.add(klass);
    }
    const at = options.now ?? this.clock();
    assertEpoch(at, 'now');
    if (options.note !== undefined && typeof options.note !== 'string') {
      throw new ComplianceError('erasure-invalid-request', 'note must be a string', { field: 'note' });
    }
    const request: ErasureRequest = Object.freeze({
      id: `erasure-${at.toString(36)}-${(this.sequence++).toString(36)}`,
      subjectRef,
      requestedAt: at,
      scope: Object.freeze([...scope]),
      status: 'pending',
      ...(options.note !== undefined ? { note: options.note } : {}),
    });
    this.requests = [...this.requests, request];
    return request;
  }

  /**
   * Resolve a pending request. Repeating the same terminal status is an
   * idempotent retry that returns the existing record; a different status
   * on an already-resolved request throws rather than rewriting history.
   */
  complete(
    id: string,
    status: ErasureTerminalStatus = 'completed',
    options: CompleteErasureOptions = {},
  ): ErasureRequest {
    if (status !== 'completed' && status !== 'partial') {
      throw new ComplianceError('erasure-invalid-request', 'completion status must be completed or partial', {
        field: 'status',
      });
    }
    const existing = this.requests.find((request) => request.id === id);
    if (!existing) {
      throw new ComplianceError('erasure-not-found', 'erasure request not found', { id });
    }
    if (existing.status !== 'pending') {
      if (existing.status === status) return existing;
      throw new ComplianceError('erasure-already-terminal', 'erasure request already resolved with another outcome', {
        id,
        status: existing.status,
      });
    }
    const at = options.now ?? this.clock();
    assertEpoch(at, 'now');
    if (options.resolution !== undefined && typeof options.resolution !== 'string') {
      throw new ComplianceError('erasure-invalid-request', 'resolution must be a string', { field: 'resolution' });
    }
    const resolved: ErasureRequest = Object.freeze({
      ...existing,
      status,
      completedAt: at,
      ...(options.resolution !== undefined ? { resolution: options.resolution } : {}),
    });
    this.requests = this.requests.map((request) => (request.id === id ? resolved : request));
    return resolved;
  }

  get(id: string): ErasureRequest | undefined {
    return this.requests.find((request) => request.id === id);
  }

  listForSubject(subjectRef: string): readonly ErasureRequest[] {
    return this.requests.filter((request) => request.subjectRef === subjectRef);
  }

  pending(): readonly ErasureRequest[] {
    return this.requests.filter((request) => request.status === 'pending');
  }

  stats(): ErasureStats {
    const stats = { total: this.requests.length, pending: 0, completed: 0, partial: 0 };
    for (const request of this.requests) {
      if (request.status === 'pending') stats.pending += 1;
      else if (request.status === 'completed') stats.completed += 1;
      else stats.partial += 1;
    }
    return stats;
  }
}
