// TrajectoryStore: persistent JSONL store for L3 trajectories with indexed
// queries (task, domain, quality band, success) — the curation input source
// and the distillation corpus of record (conventions: Store interface + JSONL).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Trajectory } from './base.js';
import { sha256Hex } from './util.js';

export interface TrajectoryQuery {
  readonly taskId?: string;
  readonly domain?: string;
  readonly successfulOnly?: boolean;
  readonly minScore?: number;
  readonly minQuality?: number;
  readonly limit?: number;
}

export interface TrajectoryStore {
  append(trajectory: Trajectory): void;
  appendMany(trajectories: readonly Trajectory[]): void;
  query(filter: TrajectoryQuery): readonly Trajectory[];
  all(): readonly Trajectory[];
  count(): number;
  /** Content hash of the full corpus (for curation reproducibility checks). */
  corpusHash(): string;
}

/** Shared query predicate so file and memory stores behave identically. */
export function matchesTrajectoryQuery(t: Trajectory, filter: TrajectoryQuery): boolean {
  if (filter.taskId && t.taskId !== filter.taskId) return false;
  if (filter.domain && t.metadata?.domain !== filter.domain) return false;
  if (filter.successfulOnly && !t.outcome.success) return false;
  if (filter.minScore !== undefined && t.outcome.score < filter.minScore) return false;
  if (filter.minQuality !== undefined && (t.outcome.qualityScore ?? t.outcome.score) < filter.minQuality) return false;
  return true;
}

function applyQuery(items: readonly Trajectory[], filter: TrajectoryQuery): readonly Trajectory[] {
  let out = items.filter((t) => matchesTrajectoryQuery(t, filter));
  if (filter.limit !== undefined) out = out.slice(0, filter.limit);
  return out;
}

export class JsonlTrajectoryStore implements TrajectoryStore {
  private readonly items: Trajectory[] = [];
  private dirty = false;

  constructor(private readonly path: string) {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path)) {
      this.items.push(...parseJsonl<Trajectory>(readFileSync(path, 'utf8')));
    }
  }

  append(trajectory: Trajectory): void {
    this.items.push(trajectory);
    this.dirty = true;
    this.flush();
  }

  appendMany(trajectories: readonly Trajectory[]): void {
    this.items.push(...trajectories);
    this.dirty = true;
    this.flush();
  }

  /** Persist when unflushed writes exist; rewrites the full JSONL corpus. */
  flush(): void {
    if (!this.dirty) return;
    const content = this.items.map((t) => JSON.stringify(t)).join('\n') + '\n';
    writeFileSync(this.path, content, 'utf8');
    this.dirty = false;
  }

  query(filter: TrajectoryQuery): readonly Trajectory[] {
    return applyQuery(this.items, filter);
  }

  all(): readonly Trajectory[] {
    return [...this.items];
  }

  count(): number {
    return this.items.length;
  }

  corpusHash(): string {
    return sha256Hex(this.items.map((t) => `${t.id}:${t.outcome.score}`).join('|'));
  }
}

/** In-memory trajectory store (tests / ephemeral). */
export class MemoryTrajectoryStore implements TrajectoryStore {
  private readonly items: Trajectory[] = [];

  append(trajectory: Trajectory): void {
    this.items.push(trajectory);
  }

  appendMany(trajectories: readonly Trajectory[]): void {
    this.items.push(...trajectories);
  }

  flush(): void {
    // no-op for in-memory store
  }

  query(filter: TrajectoryQuery): readonly Trajectory[] {
    return applyQuery(this.items, filter);
  }

  all(): readonly Trajectory[] {
    return [...this.items];
  }

  count(): number {
    return this.items.length;
  }

  corpusHash(): string {
    return sha256Hex(this.items.map((t) => `${t.id}:${t.outcome.score}`).join('|'));
  }
}

function parseJsonl<T>(text: string): T[] {
  const out: T[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    out.push(JSON.parse(trimmed) as T);
  }
  return out;
}
