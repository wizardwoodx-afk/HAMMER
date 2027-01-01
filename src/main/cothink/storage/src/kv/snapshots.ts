/**
 * Whole-engine capture and restore.
 *
 * Restorable systems contribute one section each into a single versioned
 * envelope with a deterministic checksum. On load the envelope is validated
 * before use, then contributors restore independently: one corrupt or failing
 * section never blocks the others.
 */

import { err, ok } from "./ports.js";
import type { KeyValueStore, StorageResult, StoredRecord } from "./ports.js";

/** FNV-1a over UTF-16 code units; stable across runs and platforms. */
export function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export interface SnapshotContributor {
  readonly name: string;
  snapshot(): unknown;
  restore(state: unknown): void;
}

export interface EngineSnapshot {
  readonly format: "cothink-engine-snapshot";
  readonly engineVersion: string;
  readonly createdAt: number;
  readonly checksum: string;
  readonly contributors: Readonly<Record<string, unknown>>;
}

export interface RestoreReport {
  readonly restored: readonly string[];
  readonly skipped: readonly { readonly name: string; readonly reason: string }[];
}

function checksumOf(contributors: Readonly<Record<string, unknown>>): string {
  return stableHash(JSON.stringify(contributors)).toString(16).padStart(8, "0");
}

/** Collect every contributor into one checksummed envelope. */
export function captureSnapshot(
  contributors: readonly SnapshotContributor[],
  engineVersion: string,
  at: number,
): EngineSnapshot {
  const collected: Record<string, unknown> = {};
  for (const contributor of contributors) {
    try {
      collected[contributor.name] = contributor.snapshot();
    } catch {
      collected[contributor.name] = { __error: "snapshot failed" };
    }
  }
  return Object.freeze({
    format: "cothink-engine-snapshot" as const,
    engineVersion,
    createdAt: at,
    checksum: checksumOf(collected),
    contributors: collected,
  });
}

/** Validate shape and checksum before trusting an envelope. */
export function validateSnapshot(snapshot: unknown): StorageResult<EngineSnapshot> {
  if (typeof snapshot !== "object" || snapshot === null) {
    return err({ code: "INVALID_INPUT", message: "snapshot is not an object" });
  }
  const candidate = snapshot as Partial<EngineSnapshot>;
  if (candidate.format !== "cothink-engine-snapshot") {
    return err({ code: "INVALID_INPUT", message: "unknown snapshot format" });
  }
  if (typeof candidate.contributors !== "object" || candidate.contributors === null) {
    return err({ code: "INVALID_INPUT", message: "snapshot has no contributors" });
  }
  if (typeof candidate.checksum !== "string") {
    return err({ code: "INVALID_INPUT", message: "snapshot checksum missing" });
  }
  const recomputed = checksumOf(candidate.contributors);
  if (recomputed !== candidate.checksum) {
    return err({
      code: "CONFLICT",
      message: `snapshot checksum mismatch: have ${candidate.checksum}, computed ${recomputed}`,
    });
  }
  return ok(snapshot as EngineSnapshot);
}

/** Restore each contributor from its own section, collecting failures. */
export function restoreSnapshot(snapshot: EngineSnapshot, contributors: readonly SnapshotContributor[]): RestoreReport {
  const restored: string[] = [];
  const skipped: { name: string; reason: string }[] = [];
  for (const contributor of contributors) {
    const state = snapshot.contributors[contributor.name];
    if (state === undefined) {
      skipped.push({ name: contributor.name, reason: "no section in snapshot" });
      continue;
    }
    if (typeof state === "object" && state !== null && "__error" in (state as Record<string, unknown>)) {
      skipped.push({ name: contributor.name, reason: "source section was corrupt" });
      continue;
    }
    try {
      contributor.restore(state);
      restored.push(contributor.name);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      skipped.push({ name: contributor.name, reason: message });
    }
  }
  return { restored, skipped };
}

/** Persist an envelope through a key/value store. */
export async function saveSnapshot(
  store: KeyValueStore,
  namespace: string,
  key: string,
  snapshot: EngineSnapshot,
  expectedVersion?: number,
): Promise<StorageResult<StoredRecord<EngineSnapshot>>> {
  return store.put(namespace, key, snapshot, expectedVersion);
}

/** Load and validate an envelope through a key/value store. */
export async function loadSnapshot(
  store: KeyValueStore,
  namespace: string,
  key: string,
): Promise<StorageResult<EngineSnapshot | null>> {
  const record = await store.get<EngineSnapshot>(namespace, key);
  if (record === null) return ok(null);
  return validateSnapshot(record.value);
}
