// Checkpoint store for L3 long-running jobs (search campaigns, distill
// pipelines): JSON-file snapshots with checksums, atomic-ish write via
// temp+rename, and restore validation. Side-effect class per conventions.

import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Hex } from './util.js';

export interface Checkpoint {
  readonly id: string;
  readonly kind: string;
  readonly createdAt: number;
  readonly payload: unknown;
}

interface StoredCheckpoint extends Checkpoint {
  readonly sha256: string;
}

export interface CheckpointStore {
  save(kind: string, id: string, payload: unknown): void;
  load(kind: string, id: string): Checkpoint | undefined;
  list(kind: string): readonly Checkpoint[];
  latest(kind: string): Checkpoint | undefined;
  prune(kind: string, keep: number): number;
}

const TMP_SUFFIX = '.tmp';

export class FileCheckpointStore implements CheckpointStore {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
  }

  private pathFor(kind: string, id: string): string {
    return join(this.dir, `${kind}__${id}.json`);
  }

  save(kind: string, id: string, payload: unknown): void {
    const record: StoredCheckpoint = {
      id,
      kind,
      createdAt: Date.now(),
      payload,
      sha256: sha256Hex(JSON.stringify(payload)),
    };
    const path = this.pathFor(kind, id);
    const tmp = path + TMP_SUFFIX;
    writeFileSync(tmp, JSON.stringify(record), 'utf8');
    renameSync(tmp, path);
  }

  load(kind: string, id: string): Checkpoint | undefined {
    return this.loadValidated(this.pathFor(kind, id));
  }

  list(kind: string): readonly Checkpoint[] {
    const prefix = `${kind}__`;
    if (!existsSync(this.dir)) return [];
    const files = readdirSync(this.dir)
      .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
      .sort();
    return files.map((f) => this.loadValidated(join(this.dir, f))).filter((c): c is Checkpoint => c !== undefined);
  }

  latest(kind: string): Checkpoint | undefined {
    const all = this.list(kind);
    return all.length === 0 ? undefined : all.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
  }

  prune(kind: string, keep: number): number {
    const all = this.list(kind);
    if (all.length <= keep) return 0;
    const doomed = all.slice(0, all.length - keep);
    for (const c of doomed) {
      const p = this.pathFor(kind, c.id);
      if (existsSync(p)) unlinkSync(p);
    }
    return doomed.length;
  }

  private loadValidated(path: string): Checkpoint | undefined {
    if (!existsSync(path)) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      return undefined; // corrupt file — treat as missing
    }
    const rec = parsed as StoredCheckpoint;
    if (typeof rec.id !== 'string' || typeof rec.kind !== 'string' || rec.sha256 === undefined) {
      return undefined;
    }
    const actual = sha256Hex(JSON.stringify(rec.payload));
    if (actual !== rec.sha256) {
      return undefined; // checksum mismatch — refuse to restore
    }
    return { id: rec.id, kind: rec.kind, createdAt: rec.createdAt, payload: rec.payload };
  }
}

/** In-memory checkpoint store for tests and ephemeral runs. */
export class MemoryCheckpointStore implements CheckpointStore {
  private readonly map = new Map<string, StoredCheckpoint>();

  save(kind: string, id: string, payload: unknown): void {
    this.map.set(`${kind}__${id}`, {
      id,
      kind,
      createdAt: Date.now(),
      payload,
      sha256: sha256Hex(JSON.stringify(payload)),
    });
  }

  load(kind: string, id: string): Checkpoint | undefined {
    const rec = this.map.get(`${kind}__${id}`);
    if (!rec) return undefined;
    return { id: rec.id, kind: rec.kind, createdAt: rec.createdAt, payload: rec.payload };
  }

  list(kind: string): readonly Checkpoint[] {
    return [...this.map.values()]
      .filter((r) => r.kind === kind)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((r) => ({ id: r.id, kind: r.kind, createdAt: r.createdAt, payload: r.payload }));
  }

  latest(kind: string): Checkpoint | undefined {
    const all = this.list(kind);
    return all.length === 0 ? undefined : all.at(-1);
  }

  prune(kind: string, keep: number): number {
    const all = this.list(kind);
    if (all.length <= keep) return 0;
    const doomed = all.slice(0, all.length - keep);
    for (const c of doomed) this.map.delete(`${kind}__${c.id}`);
    return doomed.length;
  }
}
