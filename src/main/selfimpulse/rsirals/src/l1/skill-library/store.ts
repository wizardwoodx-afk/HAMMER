/**
 * SkillStore — persistence for versioned SkillEntries behind an interface
 * with JSONL and in-memory implementations (conventions: interface + file impl).
 */
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { SkillStoreFailureError, SkillNotFoundError } from '../errors.js';
import { isFileNotFound } from '../utils.js';
import { parseSkillEntry, type SkillEntry } from '../schemas/skill.js';

export interface SkillStore {
  readonly kind: 'jsonl' | 'memory';
  /** Insert a brand-new entry (id must not exist). */
  insert(entry: SkillEntry, signal?: AbortSignal): Promise<void>;
  /** Replace an entry wholesale (version arrays included). */
  put(entry: SkillEntry, signal?: AbortSignal): Promise<void>;
  get(id: string, signal?: AbortSignal): Promise<SkillEntry>;
  find(id: string, signal?: AbortSignal): Promise<SkillEntry | null>;
  byName(name: string, signal?: AbortSignal): Promise<SkillEntry | null>;
  list(signal?: AbortSignal): Promise<SkillEntry[]>;
  delete(id: string, signal?: AbortSignal): Promise<boolean>;
  count(signal?: AbortSignal): Promise<number>;
}

function validate(raw: unknown): SkillEntry {
  const res = parseSkillEntry(raw);
  return res;
}

export class MemorySkillStore implements SkillStore {
  readonly kind = 'memory' as const;
  private readonly map = new Map<string, SkillEntry>();

  async insert(entry: SkillEntry): Promise<void> {
    if (this.map.has(entry.id)) {
      throw new SkillStoreFailureError(`duplicate skill id '${entry.id}'`);
    }
    this.map.set(entry.id, entry);
  }

  async put(entry: SkillEntry): Promise<void> {
    if (!this.map.has(entry.id)) throw new SkillNotFoundError(entry.id);
    this.map.set(entry.id, entry);
  }

  async get(id: string): Promise<SkillEntry> {
    const e = this.map.get(id);
    if (!e) throw new SkillNotFoundError(id);
    return e;
  }

  async find(id: string): Promise<SkillEntry | null> {
    return this.map.get(id) ?? null;
  }

  async byName(name: string): Promise<SkillEntry | null> {
    for (const e of this.map.values()) {
      if (e.metadata.name === name) return e;
    }
    return null;
  }

  async list(): Promise<SkillEntry[]> {
    return [...this.map.values()];
  }

  async delete(id: string): Promise<boolean> {
    return this.map.delete(id);
  }

  async count(): Promise<number> {
    return this.map.size;
  }

  all(): SkillEntry[] {
    return [...this.map.values()];
  }
}

export class JsonlSkillStore implements SkillStore {
  readonly kind = 'jsonl' as const;
  private map = new Map<string, SkillEntry>();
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
          if (!isFileNotFound(e)) throw new SkillStoreFailureError(`failed reading ${this.filePath}`, e);
          this.loaded = true;
          return;
        }
        const m = new Map<string, SkillEntry>();
        for (const [i, line] of text.split('\n').entries()) {
          const t = line.trim();
          if (!t) continue;
          try {
            const e = validate(JSON.parse(t));
            m.set(e.id, e);
          } catch (err) {
            throw new SkillStoreFailureError(`corrupt skill JSONL line ${i + 1} in ${this.filePath}`, err);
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

  async insert(entry: SkillEntry, signal?: AbortSignal): Promise<void> {
    await this.ensureLoaded(signal);
    if (this.map.has(entry.id)) {
      throw new SkillStoreFailureError(`duplicate skill id '${entry.id}'`);
    }
    this.map.set(entry.id, entry);
    await this.persist();
  }

  async put(entry: SkillEntry, signal?: AbortSignal): Promise<void> {
    await this.ensureLoaded(signal);
    if (!this.map.has(entry.id)) throw new SkillNotFoundError(entry.id);
    this.map.set(entry.id, entry);
    await this.persist();
  }

  async get(id: string, signal?: AbortSignal): Promise<SkillEntry> {
    await this.ensureLoaded(signal);
    const e = this.map.get(id);
    if (!e) throw new SkillNotFoundError(id);
    return e;
  }

  async find(id: string, signal?: AbortSignal): Promise<SkillEntry | null> {
    await this.ensureLoaded(signal);
    return this.map.get(id) ?? null;
  }

  async byName(name: string, signal?: AbortSignal): Promise<SkillEntry | null> {
    await this.ensureLoaded(signal);
    for (const e of this.map.values()) {
      if (e.metadata.name === name) return e;
    }
    return null;
  }

  async list(signal?: AbortSignal): Promise<SkillEntry[]> {
    await this.ensureLoaded(signal);
    return [...this.map.values()];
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

export function createSkillStore(path: string | null): SkillStore {
  return path === null ? new MemorySkillStore() : new JsonlSkillStore(path);
}
