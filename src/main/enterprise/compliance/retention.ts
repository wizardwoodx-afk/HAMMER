/**
 * SelfImpulse Enterprise Agent Platform
 * src/compliance/retention.ts
 *
 * Retention classes and the keep/purge decision primitive. Stores,
 * schedulers and erasure workflows share one vocabulary for "how long may
 * this live": every retained record carries a class, and a RetentionPolicy
 * turns (class, createdAt, deletedAt) into a deterministic decision plus the
 * exact timestamp at which the record becomes purgeable.
 *
 * Design points:
 *   - "Keep forever" is `null`, not a sentinel number: `createdAt +
 *     Number.MAX_SAFE_INTEGER` silently overflows past the safe-integer
 *     range, while `null` stays honest through arithmetic and comparison.
 *   - An explicit user deletion (`deletedAt`) accelerates the purge instead
 *     of waiting out the class TTL; the grace window still applies so
 *     backups and in-flight readers can drain.
 *   - Per-class overrides are validated once at write time, so a sweep can
 *     never silently run with a negative or fractional TTL.
 */

import { ComplianceError } from './errors.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Every retention class the platform understands. */
export const RETENTION_CLASSES = [
  'security-audit',
  'conversation',
  'file-record',
  'quarantine',
  'connector-credential',
  'telemetry',
  'ephemeral',
] as const;

export type RetentionClass = (typeof RETENTION_CLASSES)[number];

/**
 * Default keep window per class in milliseconds; `null` means the record
 * lives until the user deletes it.
 */
export const RETENTION_DEFAULTS_MS: Readonly<Record<RetentionClass, number | null>> = Object.freeze({
  // Audit chains, tamper events, gate decisions: long enough to cover an
  // annual audit cycle plus the regulatory six-month floor.
  'security-audit': 400 * DAY_MS,
  conversation: 365 * DAY_MS,
  // User-owned files are never expired by policy, only by the user.
  'file-record': null,
  // Quarantined uploads nobody claimed.
  quarantine: 30 * DAY_MS,
  // Revoked connector tokens: a month to unwind in-flight sessions.
  'connector-credential': 30 * DAY_MS,
  telemetry: 90 * DAY_MS,
  // In-memory only: purgeable the moment it is swept.
  ephemeral: 0,
});

/** One record under retention management. */
export interface RetentionItem {
  readonly id: string;
  readonly klass: RetentionClass;
  /** Epoch ms when the record was written. */
  readonly createdAt: number;
  /** Epoch ms when the user deleted it (accelerates the purge). */
  readonly deletedAt?: number;
}

export interface RetentionDecision {
  readonly item: RetentionItem;
  readonly action: 'keep' | 'purge';
  /** Epoch ms at which the record becomes purgeable; `null` = no schedule. */
  readonly purgeAt: number | null;
}

export interface RetentionSweep {
  readonly purge: readonly RetentionItem[];
  readonly keep: readonly RetentionItem[];
  /** Earliest purge time among kept records; `null` when nothing is scheduled. */
  readonly nextPurgeAt: number | null;
}

export interface RetentionDecideOptions {
  /** Delay applied on top of the class TTL (legal hold drain, backup lag). */
  graceMs?: number;
}

function assertRetentionClass(klass: unknown): asserts klass is RetentionClass {
  if (typeof klass !== 'string' || !(RETENTION_CLASSES as readonly string[]).includes(klass)) {
    throw new ComplianceError('retention-unknown-class', 'unknown retention class', {
      klass: typeof klass === 'string' ? klass : typeof klass,
      known: RETENTION_CLASSES,
    });
  }
}

function assertTimestamp(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ComplianceError('retention-invalid-item', 'retention timestamp must be a non-negative safe integer', {
      field,
    });
  }
}

/**
 * Class-based retention policy with per-class overrides. The clock is
 * injectable so decisions are deterministic in tests and schedulers.
 */
export class RetentionPolicy {
  private readonly overrides = new Map<RetentionClass, number | null>();

  constructor(readonly now: () => number = Date.now) {}

  /** Override one class TTL (ms), or `null` for "until deleted". */
  setTtl(klass: RetentionClass, ttlMs: number | null): void {
    assertRetentionClass(klass);
    if (ttlMs !== null && (!Number.isSafeInteger(ttlMs) || ttlMs < 0)) {
      throw new ComplianceError('retention-invalid-ttl', 'retention ttl must be a non-negative safe integer or null', {
        klass,
      });
    }
    this.overrides.set(klass, ttlMs);
  }

  /** Drop an override so the class falls back to its default. */
  clearTtl(klass: RetentionClass): void {
    assertRetentionClass(klass);
    this.overrides.delete(klass);
  }

  /** Effective keep window for a class; `null` means "until deleted". */
  ttlFor(klass: RetentionClass): number | null {
    assertRetentionClass(klass);
    return this.overrides.has(klass) ? (this.overrides.get(klass) ?? null) : RETENTION_DEFAULTS_MS[klass];
  }

  /**
   * Decide one record. A record is purgeable at:
   *   - `deletedAt + graceMs` when the user already deleted it (deletion
   *     accelerates retention, it never extends it), or
   *   - `createdAt + ttl + graceMs` otherwise, or
   *   - never, when the class is indefinite and the record was not deleted.
   */
  decide(item: RetentionItem, options: RetentionDecideOptions = {}): RetentionDecision {
    if (!item || typeof item !== 'object') {
      throw new ComplianceError('retention-invalid-item', 'retention item must be an object');
    }
    if (typeof item.id !== 'string' || item.id.length === 0) {
      throw new ComplianceError('retention-invalid-item', 'retention item id must be a non-empty string', {
        field: 'id',
      });
    }
    assertRetentionClass(item.klass);
    assertTimestamp(item.createdAt, 'createdAt');
    if (item.deletedAt !== undefined) assertTimestamp(item.deletedAt, 'deletedAt');
    const graceMs = options.graceMs ?? 0;
    if (!Number.isSafeInteger(graceMs) || graceMs < 0) {
      throw new ComplianceError('retention-invalid-item', 'graceMs must be a non-negative safe integer', {
        field: 'graceMs',
      });
    }

    const ttl = this.ttlFor(item.klass);
    let purgeAt: number | null;
    if (item.deletedAt !== undefined) {
      purgeAt = item.deletedAt + graceMs;
    } else if (ttl === null) {
      purgeAt = null;
    } else {
      purgeAt = item.createdAt + ttl + graceMs;
    }
    return {
      item,
      action: purgeAt !== null && this.now() >= purgeAt ? 'purge' : 'keep',
      purgeAt,
    };
  }

  /** Batch decision plus the next timestamp a scheduler should wake at. */
  sweep(items: readonly RetentionItem[], options: RetentionDecideOptions = {}): RetentionSweep {
    const purge: RetentionItem[] = [];
    const keep: RetentionItem[] = [];
    let nextPurgeAt: number | null = null;
    for (const item of items) {
      const decision = this.decide(item, options);
      if (decision.action === 'purge') {
        purge.push(item);
      } else {
        keep.push(item);
        if (decision.purgeAt !== null && (nextPurgeAt === null || decision.purgeAt < nextPurgeAt)) {
          nextPurgeAt = decision.purgeAt;
        }
      }
    }
    return { purge, keep, nextPurgeAt };
  }
}
