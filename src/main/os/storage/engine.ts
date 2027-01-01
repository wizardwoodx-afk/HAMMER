/**
 * SelfImpulse OS — storage/engine
 *
 * The embedded vault engine: one ENCRYPTED file per space
 * (`<dataRoot>/<space>/db.vault`) holding `{ version, savedAt, tables }`,
 * wholly sealed with the space keyring. The store keeps every table as an
 * in-memory `Map` and persists through a `PersistenceSink` (atomic file
 * writes in production, a static in-memory map for tests/simulations).
 *
 * Non-negotiables enforced here:
 *   - THE WALL: a row carrying a `space` stamp that differs from the pool's
 *     space is refused on `put` AND on `get` with `WallViolationError` —
 *     never softened, never worked around.
 *   - Sealed at rest: the sink only ever receives the sealed envelope; no
 *     readable content crosses the persistence boundary.
 *   - Soft delete: `deletedAt` tombstones stay in the file (reversible) but
 *     are hidden from `get/find/first/all/count/stats`.
 *   - Forward compatibility: unknown table keys and newer-engine rows
 *     round-trip untouched; only a newer envelope VERSION is refused.
 */

import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { systemClock } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import { OsError, WallViolationError, toOsError } from "@/main/os/kernel/errors";
import type { Space } from "@/main/os/kernel/space";
import type { TableName } from "@/main/os/schemas/shared";
import { keyringFor } from "@/main/os/wall/keys";
import type { SpaceKeyring } from "@/main/os/wall/keys";
import { STORE_ENVELOPE_VERSION, openJson, sealJson, type VaultRow } from "./crypto";
import { migrate, type VaultEnvelope } from "./migrations";
import type {
  SpaceStore,
  SpaceTable,
  StorageOpenOpts,
  TableQuery,
  TableStats,
} from "./types";

/* ---------------------------------------------------------------- */
/* Validation schemas                                                */
/* ---------------------------------------------------------------- */

/** Post-migration envelope shape check (rows stay `unknown` here). */
const envelopeSchema = z.object({
  version: z.number().int().min(0),
  savedAt: z.string(),
  tables: z.record(z.string(), z.array(z.unknown())),
});

/** Minimum row contract: a JSON object with a non-empty string `id`. */
const rowShapeSchema = z.object({ id: z.string().min(1) });

/* ---------------------------------------------------------------- */
/* Small internal helpers                                            */
/* ---------------------------------------------------------------- */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Deep-clone a row via JSON round-trip (rows are always pure JSON). */
function cloneRow(row: VaultRow): VaultRow {
  return JSON.parse(JSON.stringify(row)) as VaultRow;
}

/** A row is soft-deleted when its `deletedAt` tombstone is set. */
function isDeleted(row: VaultRow): boolean {
  return row.deletedAt != null;
}

/** AND-combined equality on top-level fields (primitives only). */
function matchesWhere(row: VaultRow, where: Record<string, unknown>): boolean {
  for (const [field, wanted] of Object.entries(where)) {
    if (row[field] !== wanted) return false;
  }
  return true;
}

/** String compare on the ordering field (missing/blank sorts first). */
function compareRows(a: VaultRow, b: VaultRow, field: string): number {
  const av = a[field];
  const bv = b[field];
  const as = av === undefined || av === null ? "" : String(av);
  const bs = bv === undefined || bv === null ? "" : String(bv);
  if (as < bs) return -1;
  if (as > bs) return 1;
  return 0;
}

/** Clamp an optional query number to a non-negative integer. */
function positiveInt(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

/** Mark a timer as not keeping the event loop alive (Node + Bun safe). */
function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  const maybe = timer as unknown as { unref?: () => void };
  if (typeof maybe.unref === "function") maybe.unref();
}

/** Shared empty view: read paths never materialize a table that was never written. */
const EMPTY_ROWS: ReadonlyMap<string, VaultRow> = new Map<string, VaultRow>();

/* ---------------------------------------------------------------- */
/* Persistence sinks                                                  */
/* ---------------------------------------------------------------- */

/**
 * The only way the engine touches storage: a string in, a string out. The
 * sink sees ONLY the sealed envelope — never plaintext, never row objects.
 * FileSink is the production target (atomic + fsync); MemorySink backs the
 * memory driver for tests and simulations.
 */
export interface PersistenceSink {
  /** Persist the sealed envelope, replacing any previous one. */
  write(envelope: string): void;
  /** Read the sealed envelope, or null when nothing was ever written. */
  read(): string | null;
  /** Permanently remove the envelope (data rights: delete). */
  wipe(): void;
  /** Byte size of the persisted envelope (0 when absent). */
  size(): number;
}

/** Name of the single encrypted database file inside each space's root. */
export const VAULT_FILE_NAME = "db.vault";

/**
 * File-backed sink with atomic writes: the envelope goes to `<file>.tmp`
 * (fsynced) and is then `renameSync`ed over `<file>`, so a crash can never
 * leave a half-written vault. Directories are created on demand (mkdir -p).
 */
export class FileSink implements PersistenceSink {
  /** @param file Absolute or cwd-relative path of the vault file. */
  constructor(readonly file: string) {}

  write(envelope: string): void {
    const dir = dirname(this.file);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      const bytes = writeSync(fd, envelope, 0, "utf8");
      if (bytes !== Buffer.byteLength(envelope, "utf8")) {
        throw new OsError(
          "internal",
          `short write on vault tmp file (${bytes} of ${Buffer.byteLength(envelope, "utf8")} bytes)`
        );
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.file);
    this.syncDir(dir);
  }

  read(): string | null {
    try {
      return readFileSync(this.file, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return null;
      throw toOsError(error, "storage_locked");
    }
  }

  wipe(): void {
    for (const target of [this.file, `${this.file}.tmp`]) {
      try {
        rmSync(target, { force: true });
      } catch {
        /* best effort — wipe() must never mask the original error */
      }
    }
    try {
      rmdirSync(dirname(this.file));
    } catch {
      /* parent not empty or already gone — leave siblings alone */
    }
  }

  size(): number {
    try {
      return statSync(this.file).size;
    } catch {
      return 0;
    }
  }

  /** Best-effort durability of the rename itself (not all platforms allow it). */
  private syncDir(dir: string): void {
    try {
      const dfd = openSync(dir, "r");
      try {
        fsyncSync(dfd);
      } finally {
        closeSync(dfd);
      }
    } catch {
      /* directory fsync unsupported — the rename is still atomic */
    }
  }
}

/**
 * In-memory sink for tests, simulations and the memory driver. Blobs live in
 * one static `Map` keyed by `space + root`, so reopening the same logical
 * store (same space and root) sees the same sealed bytes — reopen semantics
 * without touching the filesystem. `wipeAll()` resets every blob for test
 * isolation.
 */
export class MemorySink implements PersistenceSink {
  private static readonly blobs = new Map<string, string>();

  /** @param key Unique sink key (drivers use `space::root`). */
  constructor(readonly key: string) {}

  write(envelope: string): void {
    MemorySink.blobs.set(this.key, envelope);
  }

  read(): string | null {
    return MemorySink.blobs.get(this.key) ?? null;
  }

  wipe(): void {
    MemorySink.blobs.delete(this.key);
  }

  size(): number {
    const blob = MemorySink.blobs.get(this.key);
    return blob === undefined ? 0 : Buffer.byteLength(blob, "utf8");
  }

  /** Drop every in-memory blob (test isolation only). */
  static wipeAll(): void {
    MemorySink.blobs.clear();
  }
}

/* ---------------------------------------------------------------- */
/* Store registry                                                    */
/* ---------------------------------------------------------------- */

/** Live stores in this process — `closeAllStores()` flushes and drops these. */
const liveStores = new Set<VaultSpaceStore>();

/**
 * Flush every live store (persist + fsync) and clear the registry. Test
 * shutdown hook: guarantees deferred writes land and no timer survives the
 * suite. Does NOT destroy data — the vault files stay on disk.
 */
export async function closeAllStores(): Promise<void> {
  for (const store of [...liveStores]) {
    try {
      await store.flush();
    } catch {
      /* best-effort shutdown — one failing store must not block the rest */
    }
  }
  liveStores.clear();
}

/** Engine-level open options: contract opts plus an injectable clock. */
export type VaultOpenOpts = StorageOpenOpts & { clock?: Clock };

/* ---------------------------------------------------------------- */
/* VaultSpaceStore                                                   */
/* ---------------------------------------------------------------- */

/**
 * One space's encrypted database: a family of tables sharing one sealed
 * `db.vault` file. Rows live in in-memory `Map`s (per table, keyed by id);
 * every mutation re-seals the whole envelope through the sink (write-through
 * by default, or debounced via `flushIntervalMs`). Open ONE store per
 * space+root in a process — two handles on the same file would race
 * last-writer-wins.
 */
export class VaultSpaceStore implements SpaceStore {
  readonly space: Space;
  /** The space's vault directory: `<dataRoot>/<space>` (physical wall edge). */
  readonly root: string;

  private readonly ring: SpaceKeyring;
  private readonly sink: PersistenceSink;
  private readonly clock: Clock;
  private readonly flushIntervalMs: number;
  private readonly tables = new Map<string, Map<string, VaultRow>>();
  private readonly lastWriteByTable = new Map<string, string>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private deferredFailure: unknown = null;

  private constructor(
    space: Space,
    root: string,
    sink: PersistenceSink,
    ring: SpaceKeyring,
    clock: Clock,
    flushIntervalMs: number
  ) {
    this.space = space;
    this.root = root;
    this.sink = sink;
    this.ring = ring;
    this.clock = clock;
    this.flushIntervalMs = flushIntervalMs;
  }

  /**
   * Open (or create) a space's vault: derive the keyring, read the sink,
   * migrate the envelope forward, load every table into memory. Throws
   * `OsError('crypto_failure')` for a wrong root secret and
   * `OsError('storage_corrupt')` for unreadable/future-versioned data.
   */
  static async open(
    space: Space,
    dataRoot: string,
    sink: PersistenceSink,
    opts: VaultOpenOpts
  ): Promise<VaultSpaceStore> {
    const ring = keyringFor(space, opts.rootSecret);
    const store = new VaultSpaceStore(
      space,
      join(dataRoot, space),
      sink,
      ring,
      opts.clock ?? systemClock,
      opts.flushIntervalMs ?? 0
    );
    store.loadFromDisk();
    liveStores.add(store);
    return store;
  }

  /** Typed table handle over this store's shared in-memory map. */
  table<R extends { id: string }>(name: TableName): SpaceTable<R> {
    return new VaultSpaceTable(this, name);
  }

  /** Persist now and fsync (FileSink does the fsync inside its write). */
  async flush(): Promise<void> {
    this.raiseDeferredFailure();
    this.cancelPersistTimer();
    this.persistNow();
  }

  /**
   * Sealed whole-database envelope of the CURRENT in-memory state (data
   * rights: export). Fresh seal — does not rewrite the sink.
   */
  async exportEnvelope(): Promise<string> {
    this.raiseDeferredFailure();
    return sealJson(this.ring, this.buildEnvelope());
  }

  /**
   * Permanently destroy the space's data (data rights: delete): wipe the sink
   * (file removed) and drop all in-memory rows. The handle stays usable as a
   * fresh, empty store.
   */
  async destroy(): Promise<void> {
    this.cancelPersistTimer();
    this.sink.wipe();
    this.tables.clear();
    this.lastWriteByTable.clear();
    liveStores.delete(this);
  }

  /** Stats across all tables known to this store (live rows only). */
  async stats(): Promise<TableStats[]> {
    const out: TableStats[] = [];
    for (const name of this.tables.keys()) {
      out.push(await this.statsFor(name));
    }
    return out;
  }

  /* ---------------- internal machinery (used by tables) ----------- */

  /** @internal Get (or create) a table's id → row map — write paths only. */
  rowsOf(name: string): Map<string, VaultRow> {
    let map = this.tables.get(name);
    if (map === undefined) {
      map = new Map<string, VaultRow>();
      this.tables.set(name, map);
    }
    return map;
  }

  /** @internal Existing rows map, or undefined when the table was never written. */
  existingRows(name: string): Map<string, VaultRow> | undefined {
    return this.tables.get(name);
  }

  /** @internal Read-only view of a table's rows (empty view when absent). */
  rowsReadOnly(name: string): ReadonlyMap<string, VaultRow> {
    return this.tables.get(name) ?? EMPTY_ROWS;
  }

  /** @internal THE WALL — refuse rows whose space stamp mismatches the pool. */
  assertStamp(row: VaultRow, id: string, table: string): void {
    const stamp = row.space;
    if (stamp !== undefined && stamp !== this.space) {
      throw new WallViolationError(
        this.space,
        String(stamp),
        `row '${id}' stamped '${String(stamp)}' cannot cross into the '${this.space}' '${table}' pool`
      );
    }
  }

  /**
   * @internal Validate a row about to be stored: non-empty string id (zod),
   * space stamp equal to the pool's space (WallViolationError, never
   * softened), and full JSON serializability. Returns the frozen clone that
   * will be owned by the store.
   */
  validatedRow<R extends { id: string }>(row: R, table: string): VaultRow {
    const candidate = row as unknown as VaultRow;
    const checked = rowShapeSchema.safeParse(candidate);
    if (!checked.success) {
      throw new OsError(
        "schema_invalid",
        `table '${table}' rows must be objects with a non-empty string id`,
        { detail: { table } }
      );
    }
    this.assertStamp(candidate, String(candidate.id), table);
    try {
      return cloneRow(candidate);
    } catch {
      throw new OsError("schema_invalid", `table '${table}' row is not JSON-serializable`, {
        detail: { table },
      });
    }
  }

  /** @internal Commit an already-validated row into a table's map. */
  commitRow(clean: VaultRow, table: string): void {
    this.rowsOf(table).set(String(clean.id), clean);
    this.noteWrite(table);
    this.schedulePersist();
  }

  /** @internal Record the last write time for a table (ISO string). */
  noteWrite(table: string): void {
    this.lastWriteByTable.set(table, this.clock.iso());
  }

  /** @internal Current ISO time from the injected clock. */
  clockIso(): string {
    return this.clock.iso();
  }

  /** @internal Per-table stats (live rows; bytesOnDisk = whole vault file). */
  async statsFor(table: string): Promise<TableStats> {
    let rows = 0;
    const map = this.tables.get(table);
    if (map !== undefined) {
      for (const row of map.values()) {
        if (!isDeleted(row)) rows += 1;
      }
    }
    return {
      table: table as TableName,
      rows,
      bytesOnDisk: this.sink.size(),
      lastWriteAt: this.lastWriteByTable.get(table) ?? null,
    };
  }

  /** @internal Schedule persistence: write-through, or debounce when configured. */
  schedulePersist(): void {
    this.raiseDeferredFailure();
    if (this.flushIntervalMs <= 0) {
      this.persistNow();
      return;
    }
    if (this.persistTimer !== null) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      try {
        this.persistNow();
      } catch (error) {
        // Surface deferred-write failures on the next operation, never
        // silently swallow a lost write.
        this.deferredFailure = error;
      }
    }, this.flushIntervalMs);
    unrefTimer(this.persistTimer);
  }

  private persistNow(): void {
    this.sink.write(sealJson(this.ring, this.buildEnvelope()));
  }

  private buildEnvelope(): VaultEnvelope {
    const tables: Record<string, VaultRow[]> = {};
    for (const [name, map] of this.tables) {
      const rows: VaultRow[] = [];
      for (const row of map.values()) rows.push(row);
      tables[name] = rows;
    }
    return { version: STORE_ENVELOPE_VERSION, savedAt: this.clock.iso(), tables };
  }

  private cancelPersistTimer(): void {
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
  }

  private raiseDeferredFailure(): void {
    if (this.deferredFailure !== null) {
      const failure = this.deferredFailure;
      this.deferredFailure = null;
      throw failure;
    }
  }

  /**
   * Read the sink and load every table into memory. Wrong root secret =>
   * crypto_failure; future version => storage_corrupt; missing/junk rows are
   * skipped without throwing (forward compatibility).
   */
  private loadFromDisk(): void {
    const raw = this.sink.read();
    if (raw === null || raw.length === 0) return; // fresh vault — nothing to load
    const parsed = openJson(this.ring, raw);
    if (!isPlainObject(parsed)) {
      throw new OsError("storage_corrupt", "vault envelope is not a JSON object");
    }
    const peek = parsed.version;
    if (typeof peek === "number" && peek > STORE_ENVELOPE_VERSION) {
      throw new OsError(
        "storage_corrupt",
        `vault envelope v${peek} is newer than this engine (v${STORE_ENVELOPE_VERSION})`,
        { detail: { found: peek, supported: STORE_ENVELOPE_VERSION } }
      );
    }
    const envelope = migrate(parsed);
    const checked = envelopeSchema.safeParse(envelope);
    if (!checked.success) {
      throw new OsError("storage_corrupt", "vault envelope failed schema validation");
    }
    for (const [name, rows] of Object.entries(checked.data.tables)) {
      const map = this.rowsOf(name);
      for (const row of rows) {
        if (!isPlainObject(row)) continue; // tolerate junk — never trust it
        const id = row.id;
        if (typeof id !== "string" || id.length === 0) continue;
        map.set(id, row);
      }
    }
  }
}

/* ---------------------------------------------------------------- */
/* VaultSpaceTable                                                   */
/* ---------------------------------------------------------------- */

/**
 * One table inside one space's vault. A thin typed view over the store's
 * in-memory map — every row is cloned on the way in and out, so callers can
 * never mutate engine state by holding a reference. Enforces the wall stamp
 * on `put` and `get`; hides soft-deleted (`deletedAt`) rows from every read
 * path; `where` filters are AND-combined equality; `orderBy` is a string
 * compare applied before `limit`/`offset` slicing.
 */
export class VaultSpaceTable<R extends { id: string }> implements SpaceTable<R> {
  readonly table: TableName;
  readonly space: Space;
  private readonly store: VaultSpaceStore;

  /** @internal — create via `store.table<R>(name)`. */
  constructor(store: VaultSpaceStore, table: TableName) {
    this.store = store;
    this.table = table;
    this.space = store.space;
  }

  async get(id: string): Promise<R | null> {
    const row = this.store.rowsReadOnly(this.table).get(id) ?? null;
    if (row === null) return null;
    this.store.assertStamp(row, id, this.table);
    if (isDeleted(row)) return null;
    return cloneRow(row) as unknown as R;
  }

  async put(row: R): Promise<void> {
    const clean = this.store.validatedRow(row, this.table);
    this.store.commitRow(clean, this.table);
  }

  async delete(id: string, opts?: { soft?: boolean; deletedAt?: string }): Promise<boolean> {
    const map = this.store.existingRows(this.table);
    if (map === undefined) return false;
    const row = map.get(id);
    if (row === undefined) return false;
    this.store.assertStamp(row, id, this.table);
    if (opts?.soft === true) {
      row.deletedAt = opts.deletedAt ?? this.store.clockIso();
      this.store.noteWrite(this.table);
      this.store.schedulePersist();
      return true;
    }
    map.delete(id);
    this.store.noteWrite(this.table);
    this.store.schedulePersist();
    return true;
  }

  async count(where?: TableQuery["where"]): Promise<number> {
    let total = 0;
    for (const row of this.store.rowsReadOnly(this.table).values()) {
      if (isDeleted(row)) continue;
      if (where !== undefined && !matchesWhere(row, where)) continue;
      total += 1;
    }
    return total;
  }

  async find(query: TableQuery): Promise<R[]> {
    let rows: VaultRow[] = [];
    for (const row of this.store.rowsReadOnly(this.table).values()) {
      if (isDeleted(row)) continue;
      if (query.where !== undefined && !matchesWhere(row, query.where)) continue;
      rows.push(row);
    }
    if (query.orderBy !== undefined) {
      const { field, order } = query.orderBy;
      const direction = order === "desc" ? -1 : 1;
      rows = rows.sort((a, b) => direction * compareRows(a, b, field));
    }
    const offset = positiveInt(query.offset, 0);
    const limit = query.limit === undefined ? undefined : positiveInt(query.limit, 0);
    const sliced =
      limit === undefined ? rows.slice(offset) : rows.slice(offset, offset + limit);
    return sliced.map((row) => cloneRow(row)) as unknown as R[];
  }

  async first(where: Record<string, unknown>): Promise<R | null> {
    const rows = await this.find({ where });
    return rows.length > 0 ? rows[0] : null;
  }

  async update(id: string, fn: (row: R) => R | null): Promise<R | null> {
    const map = this.store.existingRows(this.table);
    if (map === undefined) return null;
    const row = map.get(id);
    if (row === undefined) return null;
    this.store.assertStamp(row, id, this.table);
    if (isDeleted(row)) return null;
    const next = fn(cloneRow(row) as unknown as R) as R | null | undefined;
    if (next === null || next === undefined) {
      // Returning null deletes: soft when the row shape supports tombstones.
      const soft = "deletedAt" in row;
      await this.delete(id, soft ? { soft: true } : undefined);
      return null;
    }
    // Validate BEFORE mutating: a bad row must leave the store untouched.
    const clean = this.store.validatedRow(next, this.table);
    if (String(clean.id) !== id) {
      // The updater moved the row to a new id — replace the old entry wholly.
      map.delete(id);
    }
    this.store.commitRow(clean, this.table);
    return cloneRow(clean) as unknown as R;
  }

  async all(): Promise<R[]> {
    const rows: VaultRow[] = [];
    for (const row of this.store.rowsReadOnly(this.table).values()) {
      if (!isDeleted(row)) rows.push(row);
    }
    return rows.map((row) => cloneRow(row)) as unknown as R[];
  }

  async stats(): Promise<TableStats> {
    return this.store.statsFor(this.table);
  }
}
