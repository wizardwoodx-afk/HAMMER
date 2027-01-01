/**
 * SelfImpulse OS — storage/migrations
 *
 * The vault envelope step-ladder. One sealed file per space is versioned with
 * `version` inside the envelope; when the on-disk shape evolves we register a
 * migration `from → to` here and bump `STORE_ENVELOPE_VERSION` in crypto.ts.
 * On open, the engine runs `migrate()` which walks the ladder forward one
 * step at a time until the envelope reaches the current version. Envelopes
 * from the FUTURE (version newer than this engine) are refused with
 * `OsError('storage_corrupt')` — a downgrade must never guess at a shape it
 * does not understand. Unknown TABLE names inside a same-version envelope are
 * tolerated (forward compatibility), so a newer engine's tables round-trip
 * through an older one without data loss.
 */

import { systemClock } from "@/main/os/kernel/clock";
import { OsError } from "@/main/os/kernel/errors";
import { STORE_ENVELOPE_VERSION, type VaultRow } from "./crypto";

/**
 * The post-migration shape every vault envelope has at the current version:
 * `{ version, savedAt, tables: { [name]: rows[] } }`. Rows are plain JSON
 * objects; nothing here is schema-typed — that is the engine's job on load.
 */
export interface VaultEnvelope {
  version: number;
  savedAt: string;
  tables: Record<string, VaultRow[]>;
}

/**
 * One rung in the ladder: transform an envelope stamped `from` into one
 * stamped `to`. Migrations must be pure, total and forward-only; they run
 * inside the open path before anything is trusted.
 */
export interface VaultMigration {
  readonly from: number;
  readonly to: number;
  /** Content-blind description for audit/diagnostics (never row content). */
  readonly describe: string;
  readonly migrate: (envelope: Record<string, unknown>) => Record<string, unknown>;
}

/**
 * The registry of registered migrations, ordered oldest → newest. v1 is the
 * current shape and needs no transformation (identity rung documented below);
 * the v0 rung lifts pre-version blobs (written before the version field
 * existed) into the v1 envelope.
 */
export const MIGRATIONS: readonly VaultMigration[] = [
  {
    from: 0,
    to: 1,
    describe: "pre-version vault blob → v1 envelope (stamp version, default savedAt/tables)",
    migrate: (envelope) => ({
      version: 1,
      savedAt: typeof envelope.savedAt === "string" ? envelope.savedAt : systemClock.iso(),
      tables: isTableMap(envelope.tables) ? envelope.tables : {},
    }),
  },
  {
    from: 1,
    to: 1,
    describe: "v1 identity — the current envelope shape, no transformation needed",
    migrate: (envelope) => envelope,
  },
];

/**
 * Walk `envelope` up the migration ladder to `STORE_ENVELOPE_VERSION`.
 * Unknown/future versions throw `OsError('storage_corrupt')` BEFORE any data
 * is trusted; a missing version counts as v0. The returned envelope is
 * normalized (version/savedAt/tables present) but rows are NOT validated here.
 */
export function migrate(envelope: Record<string, unknown>): VaultEnvelope {
  const raw = envelope.version;
  let version = typeof raw === "number" && Number.isFinite(raw) ? Math.trunc(raw) : 0;
  if (version > STORE_ENVELOPE_VERSION) {
    throw new OsError(
      "storage_corrupt",
      `vault envelope v${version} is newer than this engine (v${STORE_ENVELOPE_VERSION})`,
      { detail: { found: version, supported: STORE_ENVELOPE_VERSION } }
    );
  }

  let current: Record<string, unknown> = envelope;
  let steps = 0;
  while (version < STORE_ENVELOPE_VERSION) {
    // Only rungs that strictly advance the version are eligible; the v1
    // identity rung is documentation and is never selected by the ladder.
    const step = MIGRATIONS.find((m) => m.from === version && m.to > version);
    if (step === undefined) {
      throw new OsError("storage_corrupt", `no registered migration moves a vault from v${version} forward`);
    }
    current = step.migrate(current);
    if (step.to <= version) {
      throw new OsError("storage_corrupt", `migration v${step.from}→v${step.to} does not advance the version`);
    }
    version = step.to;
    steps += 1;
    if (steps > 64) {
      throw new OsError("storage_corrupt", "migration ladder did not terminate");
    }
  }
  return normalize(current);
}

/** Coerce a post-ladder envelope into the canonical v1 shape (no throw). */
function normalize(envelope: Record<string, unknown>): VaultEnvelope {
  const tables = isTableMap(envelope.tables) ? envelope.tables : {};
  return {
    version: STORE_ENVELOPE_VERSION,
    savedAt: typeof envelope.savedAt === "string" ? envelope.savedAt : systemClock.iso(),
    tables: tables as unknown as Record<string, VaultRow[]>,
  };
}

/** Structural check: an object mapping table name → array of anything. */
function isTableMap(value: unknown): value is Record<string, unknown[]> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  for (const rows of Object.values(value)) {
    if (!Array.isArray(rows)) return false;
  }
  return true;
}
