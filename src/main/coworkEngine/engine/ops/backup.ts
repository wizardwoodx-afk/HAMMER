// ============================================================================
// Snapshot listing, verification and retention for the backing store.
// ----------------------------------------------------------------------------
// A snapshot is produced by the host through a single `vacuumInto` call, which
// writes a consistent image to a host-generated path. The path is never caller
// input; verification and pruning validate caller paths against the backup
// directory so traversal cannot reach arbitrary files.
// ============================================================================

import { Errors } from '../shared/wireErrors';
import type { Result, OpsFileStat } from './types';
import { err, ok, requireDataSource, requireHost } from './types';

/** One snapshot on disk, as listed by `listSnapshots`. */
export interface SnapshotInfo {
  readonly path: string;
  readonly bytes: number;
  /** Creation time (file mtime) as an ISO string. */
  readonly createdAt: string;
}

export interface SnapshotResult {
  readonly path: string;
  readonly bytes: number;
  /** sha256 hex digest of the snapshot file. */
  readonly checksum: string;
}

export interface VerifySnapshotResult {
  readonly bytes: number;
  readonly checksum: string;
  /** Table count of the live store at verification time. */
  readonly tables: number;
}

export interface PruneResult {
  readonly kept: ReadonlyArray<SnapshotInfo>;
  readonly removed: ReadonlyArray<string>;
  readonly failed: ReadonlyArray<{ readonly path: string; readonly error: string }>;
}

/** Snapshot filename pattern: backup-YYYYMMDDTHHMMSS-SSS.db (UTC). */
export const BACKUP_FILENAME_RE = /^backup-\d{8}T\d{6}-\d{3}\.db$/;
/** Default retention when the caller does not specify one. */
export const BACKUP_DEFAULT_KEEP = 10;

let snapshotQueue: Promise<unknown> = Promise.resolve();

/** Serialize a task so concurrent calls cannot collide on filenames or locks. */
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const next = snapshotQueue.then(task, task);
  snapshotQueue = next.catch(() => undefined);
  return next;
}

/**
 * Resolve the backing-store file from the DATABASE_URL environment variable.
 * Non-file URLs return a null path; the caller decides how loud to be.
 */
export function resolveDatabaseFile(): Result<{ readonly url: string; readonly path: string | null }> {
  const hostResult = requireHost();
  if (!hostResult.ok) return hostResult;
  const host = hostResult.value;
  const url = host.getenv('DATABASE_URL') ?? '';
  if (url.length === 0) {
    return err(Errors.invalidInput('DATABASE_URL is not set.', 'DATABASE_URL'));
  }
  if (!url.startsWith('file:')) {
    return ok({ url, path: null });
  }
  const withoutScheme = url.slice('file:'.length);
  const withoutQuery = withoutScheme.split('?')[0] ?? withoutScheme;
  if (withoutQuery.length === 0) {
    return err(Errors.invalidInput('DATABASE_URL uses the file: scheme but carries no path.', 'DATABASE_URL'));
  }
  const resolved = host.isAbsolute(withoutQuery) ? withoutQuery : host.resolvePath(host.cwd(), withoutQuery);
  return ok({ url, path: resolved });
}

function backupDir(dbPath: string): string {
  const hostResult = requireHost();
  if (!hostResult.ok) return '';
  return hostResult.value.dirname(dbPath);
}

/** UTC timestamped snapshot filename (colons are unsafe on some filesystems). */
function snapshotFilename(at: Date): string {
  const compact = at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, '');
  const millis = String(at.getUTCMilliseconds()).padStart(3, '0');
  return `backup-${compact}-${millis}.db`;
}

/** List snapshots in a directory, newest first. An absent directory yields []. */
async function listSnapshotsInternal(): Promise<SnapshotInfo[]> {
  const resolved = resolveDatabaseFile();
  const hostResult = requireHost();
  if (!resolved.ok || !hostResult.ok || resolved.value.path === null) return [];
  const host = hostResult.value;
  const dir = backupDir(resolved.value.path);
  let names: string[];
  try {
    names = await host.readdir(dir);
  } catch {
    return [];
  }
  const infos: SnapshotInfo[] = [];
  for (const name of names) {
    if (!BACKUP_FILENAME_RE.test(name)) continue;
    const filePath = host.joinPath(dir, name);
    try {
      const stat: OpsFileStat = await host.stat(filePath);
      if (!stat.isFile) continue;
      infos.push({ path: filePath, bytes: stat.size, createdAt: new Date(stat.mtimeMs).toISOString() });
    } catch {
      continue;
    }
  }
  infos.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return infos;
}

/**
 * Validate a caller-supplied path: it must name a snapshot file inside the
 * backup directory. This is the traversal guard for verify and prune.
 */
function safeSnapshotPath(input: string): Result<string> {
  const resolved = resolveDatabaseFile();
  const hostResult = requireHost();
  if (!resolved.ok) return resolved;
  if (!hostResult.ok) return hostResult;
  if (resolved.value.path === null) {
    return err(
      Errors.invalidInput('Snapshot paths cannot be validated without a file: DATABASE_URL.', 'DATABASE_URL'),
    );
  }
  const host = hostResult.value;
  const dir = backupDir(resolved.value.path);
  const absolute = host.isAbsolute(input) ? input : host.resolvePath(dir, input);
  if (host.dirname(absolute) !== dir) {
    return err(Errors.invalidInput(`Snapshot path must live inside '${dir}'.`, 'path'));
  }
  if (!BACKUP_FILENAME_RE.test(host.basename(absolute))) {
    return err(Errors.invalidInput(`Snapshot filename must match ${BACKUP_FILENAME_RE.toString()}.`, 'path'));
  }
  return ok(absolute);
}

/** Table count of the live store, used as a schema fingerprint. */
async function liveTableCount(): Promise<number> {
  const sourceResult = requireDataSource();
  if (!sourceResult.ok) throw new Error(sourceResult.error.message);
  const names = await sourceResult.value.listTableNames();
  return names.length;
}

export const backup = {
  /** Create one consistent snapshot, serialized across concurrent callers. */
  async snapshot(): Promise<Result<SnapshotResult>> {
    return serialize(async (): Promise<Result<SnapshotResult>> => {
      const sourceResult = requireDataSource();
      if (!sourceResult.ok) return sourceResult;
      const hostResult = requireHost();
      if (!hostResult.ok) return hostResult;
      const host = hostResult.value;
      const resolved = resolveDatabaseFile();
      if (!resolved.ok) return resolved;
      if (resolved.value.path === null) {
        return err(
          Errors.invalidInput(
            `DATABASE_URL '${resolved.value.url}' is not a SQLite file: URL; snapshots are file-backed only.`,
            'DATABASE_URL',
          ),
        );
      }
      const dir = backupDir(resolved.value.path);
      const target = host.joinPath(dir, snapshotFilename(new Date(host.now())));

      try {
        await host.mkdir(dir);
        try {
          const existing = await host.stat(target);
          if (existing.isFile) {
            return err(
              Errors.internal(`Snapshot target '${target}' already exists (timestamp collision); retrying is safe.`),
            );
          }
        } catch {
          // The target must not exist yet; a missing file is the expected case.
        }
        await sourceResult.value.vacuumInto(target);
        const stat = await host.stat(target);
        if (stat.size === 0) {
          return err(Errors.internal(`Snapshot image at '${target}' is empty.`));
        }
        const checksum = await host.sha256File(target);
        return ok({ path: target, bytes: stat.size, checksum });
      } catch (thrown) {
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        return err(Errors.internal(`backup.snapshot() failed: ${message}`));
      }
    });
  },

  /** List existing snapshots, newest first. */
  async listSnapshots(): Promise<SnapshotInfo[]> {
    return listSnapshotsInternal();
  },

  /** Verify a snapshot file: size, checksum and the live schema table count. */
  async verifySnapshot(filePath: string): Promise<Result<VerifySnapshotResult>> {
    if (typeof filePath !== 'string' || filePath.length === 0 || filePath.length > 500) {
      return err(Errors.invalidInput('Snapshot path must be a non-empty string (max 500 chars).', 'path'));
    }
    const safePath = safeSnapshotPath(filePath);
    if (!safePath.ok) return safePath;
    const hostResult = requireHost();
    if (!hostResult.ok) return hostResult;

    try {
      const stat = await hostResult.value.stat(safePath.value);
      if (!stat.isFile) {
        return err(Errors.invalidInput(`'${safePath.value}' is not a regular file.`, 'path'));
      }
      const checksum = await hostResult.value.sha256File(safePath.value);
      const tables = await liveTableCount();
      return ok({ bytes: stat.size, checksum, tables });
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      return err(Errors.internal(`backup.verifySnapshot() failed: ${message}`));
    }
  },

  /** Prune snapshots down to the newest `keep`, collecting unlink failures. */
  async pruneSnapshots(keep?: number): Promise<Result<PruneResult>> {
    if (keep !== undefined && (!Number.isInteger(keep) || keep < 0 || keep > 10_000)) {
      return err(Errors.invalidInput('keep must be an integer between 0 and 10000.', 'keep'));
    }
    const keepCount = keep ?? BACKUP_DEFAULT_KEEP;

    try {
      const snapshots = await listSnapshotsInternal();
      const kept = snapshots.slice(0, keepCount);
      const doomed = snapshots.slice(keepCount);
      const removed: string[] = [];
      const failed: Array<{ path: string; error: string }> = [];
      const hostResult = requireHost();
      if (!hostResult.ok) return hostResult;
      for (const snapshot of doomed) {
        try {
          await hostResult.value.unlink(snapshot.path);
          removed.push(snapshot.path);
        } catch (thrown) {
          failed.push({
            path: snapshot.path,
            error: thrown instanceof Error ? thrown.message : String(thrown),
          });
        }
      }
      return ok({ kept, removed, failed });
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      return err(Errors.internal(`backup.pruneSnapshots() failed: ${message}`));
    }
  },
} as const;
