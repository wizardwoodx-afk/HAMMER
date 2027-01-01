// ArtifactStore: versioned, checksummed artifact repository for distill jobs
// (conventions: side effects in *Store classes). Writes JSONL artifacts with
// manifests, verifies integrity on read, and lists versions per kind.

import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { sha256Hex, toJsonl, fromJsonl } from '../util.js';
import type { ExportManifest } from '../types.js';

export interface ArtifactRecord {
  readonly manifest: ExportManifest;
  readonly path: string;
}

export interface ArtifactStore {
  write(kind: ExportManifest['kind'], version: string, records: readonly unknown[]): ArtifactRecord;
  read(path: string): readonly unknown[];
  verify(record: ArtifactRecord): { valid: boolean; actualSha?: string };
  list(kind?: ExportManifest['kind']): readonly ArtifactRecord[];
  delete(kind: ExportManifest['kind'], version: string): boolean;
}

interface StoredManifestFile {
  readonly manifests: readonly ExportManifest[];
}

export class FileArtifactStore implements ArtifactStore {
  private readonly dir: string;
  private readonly index: Map<string, ArtifactRecord> = new Map();

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    this.loadIndex();
  }

  private pathFor(kind: string, version: string): string {
    return join(this.dir, `${kind}_${version}.jsonl`);
  }

  private key(kind: string, version: string): string {
    return `${kind}__${version}`;
  }

  write(kind: ExportManifest['kind'], version: string, records: readonly unknown[]): ArtifactRecord {
    const path = this.pathFor(kind, version);
    mkdirSync(dirname(path), { recursive: true });
    const content = toJsonl(records);
    const tmp = path + '.tmp';
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, path);
    const manifest: ExportManifest = {
      artifact: path,
      kind,
      count: records.length,
      sha256: sha256Hex(content),
      bytes: Buffer.byteLength(content, 'utf8'),
      createdAt: Date.now(),
    };
    const record: ArtifactRecord = { manifest, path };
    this.index.set(this.key(kind, version), record);
    this.saveIndex();
    return record;
  }

  read(path: string): readonly unknown[] {
    if (!existsSync(path)) throw new Error(`artifact not found: ${path}`);
    return fromJsonl(readFileSync(path, 'utf8'));
  }

  verify(record: ArtifactRecord): { valid: boolean; actualSha?: string } {
    if (!existsSync(record.path)) return { valid: false };
    const content = readFileSync(record.path, 'utf8');
    const actual = sha256Hex(content);
    return { valid: actual === record.manifest.sha256, actualSha: actual };
  }

  list(kind?: ExportManifest['kind']): readonly ArtifactRecord[] {
    return [...this.index.values()]
      .filter((r) => kind === undefined || r.manifest.kind === kind)
      .sort((a, b) => a.manifest.createdAt - b.manifest.createdAt);
  }

  delete(kind: ExportManifest['kind'], version: string): boolean {
    const key = this.key(kind, version);
    const record = this.index.get(key);
    if (!record) return false;
    if (existsSync(record.path)) unlinkSync(record.path);
    this.index.delete(key);
    this.saveIndex();
    return true;
  }

  /** Persist a manifest index so stores survive process restarts. */
  private saveIndex(): void {
    const file: StoredManifestFile = { manifests: [...this.index.values()].map((r) => r.manifest) };
    writeFileSync(join(this.dir, 'index.json'), JSON.stringify(file, null, 2), 'utf8');
  }

  private loadIndex(): void {
    const indexPath = join(this.dir, 'index.json');
    if (!existsSync(indexPath)) {
      // recover by scanning files (no index yet)
      for (const f of readdirSync(this.dir)) {
        if (!f.endsWith('.jsonl')) continue;
        const path = join(this.dir, f);
        const content = readFileSync(path, 'utf8');
        const kind = f.split('_')[0] as ExportManifest['kind'];
        this.index.set(`${kind}__${f.replace('.jsonl', '').slice(kind.length + 1)}`, {
          manifest: {
            artifact: path,
            kind,
            count: content.split('\n').filter((l) => l.trim().length > 0).length,
            sha256: sha256Hex(content),
            bytes: Buffer.byteLength(content, 'utf8'),
            createdAt: 0,
          },
          path,
        });
      }
      return;
    }
    try {
      const parsed = JSON.parse(readFileSync(indexPath, 'utf8')) as StoredManifestFile;
      for (const m of parsed.manifests) {
        const version = m.artifact.replace(/\.jsonl$/, '').split('_').slice(1).join('_');
        this.index.set(this.key(m.kind, version), { manifest: m, path: m.artifact });
      }
    } catch {
      // corrupt index — start empty; writes will rebuild it
    }
  }
}

/** In-memory artifact store for tests. */
export class MemoryArtifactStore implements ArtifactStore {
  private readonly map = new Map<string, ArtifactRecord>();
  private readonly contents = new Map<string, string>();

  write(kind: ExportManifest['kind'], version: string, records: readonly unknown[]): ArtifactRecord {
    const content = toJsonl(records);
    const manifest: ExportManifest = {
      artifact: `memory://${kind}/${version}`,
      kind,
      count: records.length,
      sha256: sha256Hex(content),
      bytes: Buffer.byteLength(content, 'utf8'),
      createdAt: Date.now(),
    };
    const record: ArtifactRecord = { manifest, path: manifest.artifact };
    this.map.set(`${kind}__${version}`, record);
    this.contents.set(manifest.artifact, content);
    return record;
  }

  read(path: string): readonly unknown[] {
    const content = this.contents.get(path);
    if (content === undefined) throw new Error(`artifact not found: ${path}`);
    return fromJsonl(content);
  }

  verify(record: ArtifactRecord): { valid: boolean; actualSha?: string } {
    const content = this.contents.get(record.path);
    if (content === undefined) return { valid: false };
    const actual = sha256Hex(content);
    return { valid: actual === record.manifest.sha256, actualSha: actual };
  }

  list(kind?: ExportManifest['kind']): readonly ArtifactRecord[] {
    return [...this.map.values()].filter((r) => kind === undefined || r.manifest.kind === kind);
  }

  delete(kind: ExportManifest['kind'], version: string): boolean {
    const rec = this.map.get(`${kind}__${version}`);
    if (!rec) return false;
    this.contents.delete(rec.path);
    return this.map.delete(`${kind}__${version}`);
  }
}
