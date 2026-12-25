// Team rollout recorder: persistent JSONL-backed trace store implementing the
// EpisodeStore port; used by curation and workflow-search replay.

import { mkdirSync, appendFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import type { EpisodeQuery, EpisodeStore, TeamEpisodeRecord } from '../ports.js';
import { newId } from '../base.js';
import { fromJsonl, toJsonl } from '../util.js';

export interface EpisodeStoreOptions {
  readonly path?: string;
  readonly maxInMemory?: number;
}

export class JsonlEpisodeStore implements EpisodeStore {
  private readonly records: TeamEpisodeRecord[] = [];
  private readonly maxInMemory: number;

  constructor(private readonly options: EpisodeStoreOptions = {}) {
    this.maxInMemory = options.maxInMemory ?? 10_000;
    if (options.path && existsSync(options.path)) {
      try {
        this.records.push(...fromJsonl<TeamEpisodeRecord>(readFileSync(options.path, 'utf8')));
      } catch {
        // corrupt tail lines are tolerated on load; fresh records still append
      }
    }
  }

  async append(episode: TeamEpisodeRecord): Promise<void> {
    const record: TeamEpisodeRecord = episode.id ? episode : { ...episode, id: newId('ep') };
    this.records.push(record);
    if (this.records.length > this.maxInMemory) this.records.shift();
    if (this.options.path) {
      mkdirSync(dirname(this.options.path), { recursive: true });
      appendFileSync(this.options.path, JSON.stringify(record) + '\n', 'utf8');
    }
  }

  async query(filter: EpisodeQuery = {}): Promise<readonly TeamEpisodeRecord[]> {
    let out = this.records;
    if (filter.teamId) out = out.filter((r) => r.teamId === filter.teamId);
    if (filter.taskId) out = out.filter((r) => r.taskId === filter.taskId);
    if (filter.workflowId) out = out.filter((r) => r.workflowId === filter.workflowId);
    if (filter.limit !== undefined) out = out.slice(-filter.limit);
    return out;
  }

  size(): number {
    return this.records.length;
  }

  dump(): string {
    return toJsonl(this.records);
  }
}

/** In-memory store for tests + ephemeral search runs. */
export class MemoryEpisodeStore implements EpisodeStore {
  private readonly records: TeamEpisodeRecord[] = [];
  constructor(private readonly max = 50_000) {}

  async append(episode: TeamEpisodeRecord): Promise<void> {
    this.records.push(episode);
    if (this.records.length > this.max) this.records.shift();
  }

  async query(filter: EpisodeQuery = {}): Promise<readonly TeamEpisodeRecord[]> {
    let out = this.records;
    if (filter.teamId) out = out.filter((r) => r.teamId === filter.teamId);
    if (filter.taskId) out = out.filter((r) => r.taskId === filter.taskId);
    if (filter.workflowId) out = out.filter((r) => r.workflowId === filter.workflowId);
    if (filter.limit !== undefined) out = out.slice(-filter.limit);
    return out;
  }

  size(): number {
    return this.records.length;
  }
}
