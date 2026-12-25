/**
 * Backup / snapshot / restore for RSIRALS data directories: gzipped-free
 * tar-like manifest that copies every store file into a snapshot dir with
 * a checksum manifest, plus restore with integrity verification.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { StoreError } from '../../core/errors/index.js';
import { sha256Short } from '../../core/utils/crypto.js';

/** Manifest row for one snapshotted file. */
export interface SnapshotEntry {
  /** Path relative to the data dir. */
  rel: string;
  bytes: number;
  checksum: string;
}

export interface SnapshotInfo {
  id: string;
  dir: string;
  createdAt: number;
  files: SnapshotEntry[];
  totalBytes: number;
}

export interface BackupManagerOptions {
  /** Root data dir containing all store files. */
  dataDir: string;
  /** Where snapshots are written (default `<dataDir>/snapshots`). */
  snapshotRoot?: string;
  /** Skip files matching these suffixes (e.g. temp files). */
  excludeSuffixes?: string[];
}

/**
 * BackupManager: `snapshot()` copies every regular file under dataDir
 * (excluding prior snapshot dirs) into `<snapshotRoot>/<id>/` with a
 * `manifest.jsonl`; `restore(id)` copies files back after verifying
 * checksums; `list()` enumerates snapshots.
 */
export class BackupManager {
  private readonly dataDir: string;
  private readonly snapshotRoot: string;
  private readonly exclude: string[];

  constructor(opts: BackupManagerOptions) {
    this.dataDir = path.resolve(opts.dataDir);
    this.snapshotRoot = path.resolve(opts.snapshotRoot ?? path.join(this.dataDir, 'snapshots'));
    this.exclude = opts.excludeSuffixes ?? ['.tmp-', '.rotated.'];
  }

  private isExcluded(rel: string): boolean {
    return this.exclude.some((s) => rel.includes(s));
  }

  private async walk(dir: string, baseDir: string, out: string[]): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const rel = path.relative(baseDir, full);
      if (e.isDirectory()) {
        if (rel === 'snapshots' || rel.startsWith('snapshots') || rel.startsWith('.migrat')) continue;
        await this.walk(full, baseDir, out);
      } else if (e.isFile()) {
        if (!this.isExcluded(rel)) out.push(full);
      }
    }
  }

  /** Create a snapshot; returns its manifest info. */
  async snapshot(id?: string): Promise<SnapshotInfo> {
    const snapshotId = id ?? `snap-${Date.now().toString(36)}-${sha256Short(this.dataDir, 4)}`;
    const dir = path.join(this.snapshotRoot, snapshotId);
    await fs.mkdir(dir, { recursive: true });
    const files: string[] = [];
    await this.walk(this.dataDir, this.dataDir, files);
    const entries: SnapshotEntry[] = [];
    let total = 0;
    for (const file of files.sort()) {
      // Manifest paths are portable data: always POSIX separators, whatever
      // the host platform produced.
      const rel = path.relative(this.dataDir, file).split(path.sep).join('/');
      const dest = path.join(dir, rel);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(file, dest);
      const buf = await fs.readFile(dest);
      const checksum = sha256Short(buf, 16);
      entries.push({ rel, bytes: buf.length, checksum });
      total += buf.length;
    }
    const manifest: SnapshotInfo = {
      id: snapshotId,
      dir,
      createdAt: Date.now(),
      files: entries,
      totalBytes: total,
    };
    await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    return manifest;
  }

  /** List available snapshots (by manifest, newest last). */
  async list(): Promise<Array<{ id: string; createdAt: number; files: number; totalBytes: number }>> {
    let dirs: string[];
    try {
      dirs = (await fs.readdir(this.snapshotRoot)).sort();
    } catch {
      return [];
    }
    const out: Array<{ id: string; createdAt: number; files: number; totalBytes: number }> = [];
    for (const d of dirs) {
      try {
        const manifest = JSON.parse(
          await fs.readFile(path.join(this.snapshotRoot, d, 'manifest.json'), 'utf8'),
        ) as SnapshotInfo;
        out.push({ id: manifest.id, createdAt: manifest.createdAt, files: manifest.files.length, totalBytes: manifest.totalBytes });
      } catch {
        /* skip malformed */
      }
    }
    return out;
  }

  /**
   * Restore a snapshot into the data dir. Verifies checksums of every file
   * before copying anything (atomic-ish: verify pass, then copy pass).
   */
  async restore(id: string): Promise<{ restored: number; bytes: number }> {
    const dir = path.join(this.snapshotRoot, id);
    const manifestRaw = await fs.readFile(path.join(dir, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(manifestRaw) as SnapshotInfo;
    // verify pass
    for (const e of manifest.files) {
      const buf = await fs.readFile(path.join(dir, e.rel)).catch(() => null);
      if (!buf) throw new StoreError(`snapshot file missing: ${e.rel}`, { id });
      if (sha256Short(buf, 16) !== e.checksum) {
        throw new StoreError(`snapshot checksum mismatch: ${e.rel}`, { id, expected: e.checksum });
      }
    }
    // copy pass
    let bytes = 0;
    for (const e of manifest.files) {
      const dest = path.join(this.dataDir, e.rel);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(path.join(dir, e.rel), dest);
      bytes += e.bytes;
    }
    return { restored: manifest.files.length, bytes };
  }
}
