import { err, ok, type Result } from '../../../kernel/src/foundation.js';

/** What a restorable system implements. */
export interface SnapshotContributor {
  readonly name: string;
  /** Deterministic snapshot of durable state. */
  snapshot(): unknown;
  /** Restore from a previously taken snapshot. */
  restore(state: unknown): void;
}

export interface EngineSnapshot {
  readonly format: 'cothink-engine-snapshot';
  readonly engineVersion: string;
  readonly createdAt: number;
  readonly checksum: string;
  readonly contributors: Readonly<Record<string, unknown>>;
}

export interface RestoreReport {
  readonly restored: readonly string[];
  readonly skipped: readonly { readonly name: string; readonly reason: string }[];
}

/** Deterministic string hash (FNV-1a 32-bit) for checksums. */
export function stableHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Capture all contributors into one envelope. */
export function captureSnapshot(contributors: readonly SnapshotContributor[], engineVersion: string, at: number): EngineSnapshot {
  const collected: Record<string, unknown> = {};
  for (const contributor of contributors) {
    try {
      collected[contributor.name] = contributor.snapshot();
    } catch {
      collected[contributor.name] = { __error: 'snapshot failed' };
    }
  }
  const checksum = stableHash(JSON.stringify(collected));
  return Object.freeze({
    format: 'cothink-engine-snapshot' as const,
    engineVersion,
    createdAt: at,
    checksum,
    contributors: collected,
  });
}

/** Validate an envelope's shape and checksum. */
export function validateSnapshot(snapshot: unknown): Result<EngineSnapshot> {
  if (typeof snapshot !== 'object' || snapshot === null) {
    return err({ code: 'INVALID_INPUT', message: 'snapshot is not an object', subsystem: 'snapshot', details: {}, at: new Date().toISOString() });
  }
  const candidate = snapshot as Partial<EngineSnapshot>;
  if (candidate.format !== 'cothink-engine-snapshot') {
    return err({ code: 'INVALID_INPUT', message: 'unknown snapshot format', subsystem: 'snapshot', details: {}, at: new Date().toISOString() });
  }
  if (typeof candidate.contributors !== 'object' || candidate.contributors === null) {
    return err({ code: 'INVALID_INPUT', message: 'snapshot has no contributors', subsystem: 'snapshot', details: {}, at: new Date().toISOString() });
  }
  if (typeof candidate.checksum !== 'string') {
    return err({ code: 'INVALID_INPUT', message: 'snapshot checksum missing', subsystem: 'snapshot', details: {}, at: new Date().toISOString() });
  }
  const recomputed = stableHash(JSON.stringify(candidate.contributors));
  if (recomputed !== candidate.checksum) {
    return err({ code: 'CONFLICT', message: `snapshot checksum mismatch (have ${candidate.checksum}, computed ${recomputed})`, subsystem: 'snapshot', details: {}, at: new Date().toISOString() });
  }
  return ok(snapshot as EngineSnapshot);
}

/** Restore contributors from a validated snapshot, best effort per system. */
export function restoreSnapshot(snapshot: EngineSnapshot, contributors: readonly SnapshotContributor[]): RestoreReport {
  const restoredMut: string[] = [];
  const skippedMut: { name: string; reason: string }[] = [];
  for (const contributor of contributors) {
    const state = snapshot.contributors[contributor.name];
    if (state === undefined) {
      skippedMut.push({ name: contributor.name, reason: 'no section in snapshot' });
      continue;
    }
    if (typeof state === 'object' && state !== null && '__error' in (state as Record<string, unknown>)) {
      skippedMut.push({ name: contributor.name, reason: 'source snapshot section was corrupt' });
      continue;
    }
    try {
      contributor.restore(state);
      restoredMut.push(contributor.name);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      skippedMut.push({ name: contributor.name, reason: message });
    }
  }
  return { restored: restoredMut, skipped: skippedMut };
}
