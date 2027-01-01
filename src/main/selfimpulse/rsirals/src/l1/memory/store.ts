/**
 * MemoryStore interfaces + JSONL implementations for long-term memory and the
 * experience replay buffer (conventions: Store interface + file-backed impl).
 */
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { MemoryStoreFailureError } from '../errors.js';
import { isFileNotFound } from '../utils.js';
import { MemoryItemSchema, ExperienceEntrySchema, type MemoryItem, type MemoryKind, type ExperienceEntry } from '../schemas/memory.js';

// ---- long-term memory -------------------------------------------------------

export interface LongTermMemoryStore {
  readonly kind: 'jsonl' | 'memory';
  upsert(item: MemoryItem, signal?: AbortSignal): Promise<void>;
  get(id: string, signal?: AbortSignal): Promise<MemoryItem | null>;
  list(query: { kinds?: MemoryKind[]; taskType?: string; limit?: number }, signal?: AbortSignal): Promise<MemoryItem[]>;
  delete(id: string, signal?: AbortSignal): Promise<boolean>;
  count(signal?: AbortSignal): Promise<number>;
}

function validateMemory(raw: unknown): MemoryItem {
  const res = MemoryItemSchema.safeParse(raw);
  if (!res.success) {
    throw new MemoryStoreFailureError(
      `corrupt memory item: ${res.error.issues.map((i) => i.message).join('; ')}`,
    );
  }
  return res.data;
}

export class MemoryLongTermStore implements LongTermMemoryStore {
  readonly kind = 'memory' as const;
  private readonly map = new Map<string, MemoryItem>();

  async upsert(item: MemoryItem): Promise<void> {
    this.map.set(item.id, item);
  }

  async get(id: string): Promise<MemoryItem | null> {
    return this.map.get(id) ?? null;
  }

  async list(query: { kinds?: MemoryKind[]; taskType?: string; limit?: number } = {}): Promise<MemoryItem[]> {
    let out = [...this.map.values()];
    if (query.kinds) out = out.filter((m) => query.kinds!.includes(m.kind));
    if (query.taskType) out = out.filter((m) => m.taskType === query.taskType || m.taskType === undefined);
    out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    return query.limit !== undefined ? out.slice(0, query.limit) : out;
  }

  async delete(id: string): Promise<boolean> {
    return this.map.delete(id);
  }

  async count(): Promise<number> {
    return this.map.size;
  }

  all(): MemoryItem[] {
    return [...this.map.values()];
  }
}

export class JsonlLongTermStore implements LongTermMemoryStore {
  readonly kind = 'jsonl' as const;
  private map = new Map<string, MemoryItem>();
  private loaded = false;
  private loadPromise?: Promise<void>;

  constructor(private readonly filePath: string) {}

  private async ensureLoaded(signal?: AbortSignal): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        signal?.throwIfAborted();
        let text: string;
        try {
          text = await readFile(this.filePath, 'utf8');
        } catch (e) {
          // Only a missing file is an empty store; other read errors must
          // surface or the next write would persist an empty map over it.
          if (!isFileNotFound(e)) throw new MemoryStoreFailureError(`failed reading ${this.filePath}`, e);
          this.loaded = true;
          return;
        }
        const m = new Map<string, MemoryItem>();
        for (const [i, line] of text.split('\n').entries()) {
          const t = line.trim();
          if (!t) continue;
          try {
            const item = validateMemory(JSON.parse(t));
            m.set(item.id, item);
          } catch (err) {
            throw new MemoryStoreFailureError(`corrupt memory JSONL line ${i + 1} in ${this.filePath}`, err);
          }
        }
        this.map = m;
        this.loaded = true;
      })().finally(() => {
        this.loadPromise = undefined;
      });
    }
    await this.loadPromise;
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const payload = [...this.map.values()].map((m) => JSON.stringify(m)).join('\n') + '\n';
    const tmp = `${this.filePath}.tmp`;
    await writeFile(tmp, payload, 'utf8');
    await rename(tmp, this.filePath);
  }

  async upsert(item: MemoryItem, signal?: AbortSignal): Promise<void> {
    await this.ensureLoaded(signal);
    this.map.set(item.id, item);
    await this.persist();
  }

  async get(id: string, signal?: AbortSignal): Promise<MemoryItem | null> {
    await this.ensureLoaded(signal);
    return this.map.get(id) ?? null;
  }

  async list(query: { kinds?: MemoryKind[]; taskType?: string; limit?: number } = {}, signal?: AbortSignal): Promise<MemoryItem[]> {
    await this.ensureLoaded(signal);
    let out = [...this.map.values()];
    if (query.kinds) out = out.filter((m) => query.kinds!.includes(m.kind));
    if (query.taskType) out = out.filter((m) => m.taskType === query.taskType || m.taskType === undefined);
    out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    return query.limit !== undefined ? out.slice(0, query.limit) : out;
  }

  async delete(id: string, signal?: AbortSignal): Promise<boolean> {
    await this.ensureLoaded(signal);
    const existed = this.map.delete(id);
    if (existed) await this.persist();
    return existed;
  }

  async count(signal?: AbortSignal): Promise<number> {
    await this.ensureLoaded(signal);
    return this.map.size;
  }
}

// ---- experience replay buffer -----------------------------------------------

export interface ReplayStore {
  readonly kind: 'jsonl' | 'memory';
  push(entry: ExperienceEntry, signal?: AbortSignal): Promise<void>;
  list(signal?: AbortSignal): Promise<ExperienceEntry[]>;
  update(entry: ExperienceEntry, signal?: AbortSignal): Promise<void>;
  delete(id: string, signal?: AbortSignal): Promise<boolean>;
  count(signal?: AbortSignal): Promise<number>;
}

function validateExperience(raw: unknown): ExperienceEntry {
  const res = ExperienceEntrySchema.safeParse(raw);
  if (!res.success) {
    throw new MemoryStoreFailureError(
      `corrupt experience entry: ${res.error.issues.map((i) => i.message).join('; ')}`,
    );
  }
  return res.data;
}

export class MemoryReplayStore implements ReplayStore {
  readonly kind = 'memory' as const;
  private readonly map = new Map<string, ExperienceEntry>();

  async push(entry: ExperienceEntry): Promise<void> {
    this.map.set(entry.id, entry);
  }

  async list(): Promise<ExperienceEntry[]> {
    return [...this.map.values()];
  }

  async update(entry: ExperienceEntry): Promise<void> {
    if (!this.map.has(entry.id)) throw new MemoryStoreFailureError(`unknown experience '${entry.id}'`);
    this.map.set(entry.id, entry);
  }

  async delete(id: string): Promise<boolean> {
    return this.map.delete(id);
  }

  async count(): Promise<number> {
    return this.map.size;
  }

  all(): ExperienceEntry[] {
    return [...this.map.values()];
  }
}

export class JsonlReplayStore implements ReplayStore {
  readonly kind = 'jsonl' as const;
  private map = new Map<string, ExperienceEntry>();
  private loaded = false;
  private loadPromise?: Promise<void>;

  constructor(private readonly filePath: string) {}

  private async ensureLoaded(signal?: AbortSignal): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        signal?.throwIfAborted();
        let text: string;
        try {
          text = await readFile(this.filePath, 'utf8');
        } catch (e) {
          // Only a missing file is an empty store; other read errors must
          // surface or the next write would persist an empty map over it.
          if (!isFileNotFound(e)) throw new MemoryStoreFailureError(`failed reading ${this.filePath}`, e);
          this.loaded = true;
          return;
        }
        const m = new Map<string, ExperienceEntry>();
        for (const [i, line] of text.split('\n').entries()) {
          const t = line.trim();
          if (!t) continue;
          try {
            const e = validateExperience(JSON.parse(t));
            m.set(e.id, e);
          } catch (err) {
            throw new MemoryStoreFailureError(`corrupt replay JSONL line ${i + 1} in ${this.filePath}`, err);
          }
        }
        this.map = m;
        this.loaded = true;
      })().finally(() => {
        this.loadPromise = undefined;
      });
    }
    await this.loadPromise;
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const payload = [...this.map.values()].map((e) => JSON.stringify(e)).join('\n') + '\n';
    const tmp = `${this.filePath}.tmp`;
    await writeFile(tmp, payload, 'utf8');
    await rename(tmp, this.filePath);
  }

  async push(entry: ExperienceEntry, signal?: AbortSignal): Promise<void> {
    await this.ensureLoaded(signal);
    this.map.set(entry.id, entry);
    await this.persist();
  }

  async list(signal?: AbortSignal): Promise<ExperienceEntry[]> {
    await this.ensureLoaded(signal);
    return [...this.map.values()];
  }

  async update(entry: ExperienceEntry, signal?: AbortSignal): Promise<void> {
    await this.ensureLoaded(signal);
    if (!this.map.has(entry.id)) throw new MemoryStoreFailureError(`unknown experience '${entry.id}'`);
    this.map.set(entry.id, entry);
    await this.persist();
  }

  async delete(id: string, signal?: AbortSignal): Promise<boolean> {
    await this.ensureLoaded(signal);
    const existed = this.map.delete(id);
    if (existed) await this.persist();
    return existed;
  }

  async count(signal?: AbortSignal): Promise<number> {
    await this.ensureLoaded(signal);
    return this.map.size;
  }
}

export function createLongTermMemoryStore(path: string | null): LongTermMemoryStore {
  return path === null ? new MemoryLongTermStore() : new JsonlLongTermStore(path);
}

export function createReplayStore(path: string | null): ReplayStore {
  return path === null ? new MemoryReplayStore() : new JsonlReplayStore(path);
}
