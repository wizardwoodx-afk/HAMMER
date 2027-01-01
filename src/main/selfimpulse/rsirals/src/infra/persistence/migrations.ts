/**
 * Migration framework for RSIRALS stores: ordered, numbered migrations with
 * a recorded migration journal (file-backed), checksum pinning so applied
 * migrations are never silently re-run against modified definitions.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { StoreError } from '../../core/errors/index.js';
import { sha256Short } from '../../core/utils/crypto.js';
import { toJsonLine } from '../../core/utils/json.js';

/** A single migration: pure async function over any store-ish object. */
export interface Migration {
  /** Monotonic version number (1, 2, 3 ...). */
  version: number;
  name: string;
  /** Human description for the journal. */
  description: string;
  /** Run the migration; must be idempotent-safe (journal prevents reruns). */
  up(ctx: MigrationContext): Promise<void>;
}

export interface MigrationContext {
  /** Data dir shared by the migration (for bespoke file transforms). */
  dataDir: string;
  /** Generic key/value migration state (persisted in journal dir). */
  kv: MigrationKv;
  /** Log lines for operators. */
  log(message: string): void;
}

/** Tiny persistent kv used by migrations to stash progress. */
export interface MigrationKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

/** A journal row: which migration ran when, with a definition checksum. */
export interface JournalEntry {
  version: number;
  name: string;
  checksum: string;
  appliedAt: number;
  durationMs: number;
}

export interface MigratorOptions {
  dataDir: string;
  migrations: Migration[];
  journalFile?: string;
}

/**
 * Migrator: journal is JSONL at `<dataDir>/migrations.jsonl` by default.
 * `migrate()` applies all pending migrations in version order, refuses to
 * run when a checksum of an applied migration changed (fail-closed), and
 * validates version monotonicity at construction.
 */
export class Migrator {
  private readonly dataDir: string;
  private readonly journalFile: string;
  private readonly migrations: Migration[];
  private readonly applied = new Map<number, JournalEntry>();
  private journalHandle: fs.FileHandle | null = null;

  constructor(opts: MigratorOptions) {
    this.dataDir = opts.dataDir;
    this.journalFile = opts.journalFile ?? path.join(opts.dataDir, 'migrations.jsonl');
    this.migrations = [...opts.migrations].sort((a, b) => a.version - b.version);
    const seen = new Set<number>();
    for (const m of this.migrations) {
      if (seen.has(m.version)) {
        throw new StoreError(`duplicate migration version ${m.version}`, { name: m.name });
      }
      seen.add(m.version);
    }
  }

  private static checksum(m: Migration): string {
    return sha256Short(`${m.version}|${m.name}|${m.description}|${m.up.toString()}`, 12);
  }

  private async openJournal(): Promise<void> {
    if (this.journalHandle) return;
    await fs.mkdir(path.dirname(this.journalFile), { recursive: true });
    try {
      const text = await fs.readFile(this.journalFile, 'utf8');
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line) as JournalEntry;
          this.applied.set(e.version, e);
        } catch {
          continue;
        }
      }
    } catch {
      /* fresh journal */
    }
    this.journalHandle = await fs.open(this.journalFile, 'a');
  }

  /** Versions already applied (per journal). */
  appliedVersions(): number[] {
    return [...this.applied.keys()].sort((a, b) => a - b);
  }

  /** Pending migration versions, in order. */
  pendingVersions(): number[] {
    return this.migrations.filter((m) => !this.applied.has(m.version)).map((m) => m.version);
  }

  /** Run all pending migrations. Returns the journal rows appended. */
  async migrate(): Promise<JournalEntry[]> {
    await this.openJournal();
    if (!this.journalHandle) throw new StoreError('journal not open', {});
    const ran: JournalEntry[] = [];
    const kv = new FileKv(path.join(this.dataDir, 'migration-state.json'));
    for (const m of this.migrations) {
      const existing = this.applied.get(m.version);
      const checksum = Migrator.checksum(m);
      if (existing) {
        if (existing.checksum !== checksum) {
          throw new StoreError(
            `migration ${m.version} (${m.name}) changed after being applied — refusing to run`,
            { appliedChecksum: existing.checksum, currentChecksum: checksum },
          );
        }
        continue;
      }
      const startedAt = Date.now();
      await m.up({ dataDir: this.dataDir, kv, log: (msg) => void msg });
      const entry: JournalEntry = {
        version: m.version,
        name: m.name,
        checksum,
        appliedAt: startedAt,
        durationMs: Date.now() - startedAt,
      };
      const line = toJsonLine(entry);
      const buf = Buffer.from(line + '\n', 'utf8');
      await this.journalHandle.write(buf, 0, buf.length);
      await this.journalHandle.sync();
      this.applied.set(m.version, entry);
      ran.push(entry);
    }
    return ran;
  }

  async close(): Promise<void> {
    if (this.journalHandle) {
      await this.journalHandle.close().catch(() => undefined);
      this.journalHandle = null;
    }
  }
}

/** JSON-file kv with overwrite-on-write semantics (migration-scale only). */
export class FileKv implements MigrationKv {
  private readonly file: string;
  private state = new Map<string, string>();
  private loaded = false;

  constructor(file: string) {
    this.file = file;
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const raw = JSON.parse(await fs.readFile(this.file, 'utf8')) as Record<string, string>;
      for (const [k, v] of Object.entries(raw)) this.state.set(k, v);
    } catch {
      /* fresh */
    }
    this.loaded = true;
  }

  async get(key: string): Promise<string | null> {
    await this.load();
    return this.state.get(key) ?? null;
  }

  async put(key: string, value: string): Promise<void> {
    await this.load();
    this.state.set(key, value);
    const obj: Record<string, string> = {};
    for (const [k, v] of this.state) obj[k] = v;
    await fs.writeFile(this.file, JSON.stringify(obj, null, 2), 'utf8');
  }
}
