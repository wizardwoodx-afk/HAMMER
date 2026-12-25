/**
 * ReflectionStore — persistence for ReflectionRecords behind an interface with
 * JSONL and in-memory implementations (same store conventions as episodes).
 */
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { MemoryStoreFailureError } from '../errors.js';
import { isFileNotFound } from '../utils.js';
import { ReflectionRecordSchema, type ReflectionArtifact, type ReflectionKind } from '../schemas/reflection.js';

export interface ReflectionStore {
  readonly kind: 'jsonl' | 'memory';
  append(record: ReflectionArtifact, signal?: AbortSignal): Promise<void>;
  byEpisode(episodeId: string, signal?: AbortSignal): Promise<ReflectionArtifact[]>;
  recent(limit: number, signal?: AbortSignal): Promise<ReflectionArtifact[]>;
  byKind(kind: ReflectionKind, limit: number, signal?: AbortSignal): Promise<ReflectionArtifact[]>;
  count(signal?: AbortSignal): Promise<number>;
}

function validate(raw: unknown): ReflectionArtifact {
  const res = ReflectionRecordSchema.safeParse(raw);
  if (!res.success) {
    throw new MemoryStoreFailureError(
      `corrupt reflection record: ${res.error.issues.map((i) => i.message).join('; ')}`,
    );
  }
  return res.data;
}

export class MemoryReflectionStore implements ReflectionStore {
  readonly kind = 'memory' as const;
  private readonly records: ReflectionArtifact[] = [];

  async append(record: ReflectionArtifact): Promise<void> {
    this.records.push(record);
  }

  async byEpisode(episodeId: string): Promise<ReflectionArtifact[]> {
    return this.records.filter((r) => r.episodeId === episodeId);
  }

  async recent(limit: number): Promise<ReflectionArtifact[]> {
    return this.records.slice(-limit).reverse();
  }

  async byKind(kind: ReflectionKind, limit: number): Promise<ReflectionArtifact[]> {
    return this.records.filter((r) => r.kind === kind).slice(-limit).reverse();
  }

  async count(): Promise<number> {
    return this.records.length;
  }

  all(): ReflectionArtifact[] {
    return [...this.records];
  }
}

export class JsonlReflectionStore implements ReflectionStore {
  readonly kind = 'jsonl' as const;
  private records: ReflectionArtifact[] = [];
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
          if (!isFileNotFound(e)) throw new MemoryStoreFailureError(`failed reading ${this.filePath}`, e);
          this.loaded = true;
          return;
        }
        const list: ReflectionArtifact[] = [];
        for (const [i, line] of text.split('\n').entries()) {
          const t = line.trim();
          if (!t) continue;
          try {
            list.push(validate(JSON.parse(t)));
          } catch (err) {
            throw new MemoryStoreFailureError(
              `corrupt reflection JSONL line ${i + 1} in ${this.filePath}`,
              err,
            );
          }
        }
        this.records = list;
        this.loaded = true;
      })().finally(() => {
        this.loadPromise = undefined;
      });
    }
    await this.loadPromise;
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const payload = this.records.map((r) => JSON.stringify(r)).join('\n') + '\n';
    const tmp = `${this.filePath}.tmp`;
    await writeFile(tmp, payload, 'utf8');
    await rename(tmp, this.filePath);
  }

  async append(record: ReflectionArtifact, signal?: AbortSignal): Promise<void> {
    await this.ensureLoaded(signal);
    this.records.push(record);
    await this.persist();
  }

  async byEpisode(episodeId: string, signal?: AbortSignal): Promise<ReflectionArtifact[]> {
    await this.ensureLoaded(signal);
    return this.records.filter((r) => r.episodeId === episodeId).reverse();
  }

  async recent(limit: number, signal?: AbortSignal): Promise<ReflectionArtifact[]> {
    await this.ensureLoaded(signal);
    return this.records.slice(-limit).reverse();
  }

  async byKind(kind: ReflectionKind, limit: number, signal?: AbortSignal): Promise<ReflectionArtifact[]> {
    await this.ensureLoaded(signal);
    return this.records.filter((r) => r.kind === kind).slice(-limit).reverse();
  }

  async count(signal?: AbortSignal): Promise<number> {
    await this.ensureLoaded(signal);
    return this.records.length;
  }
}

/** Factory: null path -> memory store. */
export function createReflectionStore(path: string | null): ReflectionStore {
  return path === null ? new MemoryReflectionStore() : new JsonlReflectionStore(path);
}
