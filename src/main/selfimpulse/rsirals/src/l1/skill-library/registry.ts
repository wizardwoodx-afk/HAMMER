/**
 * SkillRegistry — versioned skill registry (SAGE, arXiv:2512.17102). Owns
 * create/get/version/list operations over SkillStore, maintains the BM25
 * lexical index, and enforces structural validation + uniqueness constraints.
 * Retrieval, Usage/Generation/Update/Save ops live in sibling services.
 */
import type { EmbeddingProvider } from '../ports.js';
import { SkillValidationFailedError, SkillStoreFailureError } from '../errors.js';
import { contentDigest, l1Id, nowIso, clamp } from '../utils.js';
import {
  SkillEntrySchema,
  type SkillEntry,
  type SkillMetadata,
  type SkillStatus,
} from '../schemas/skill.js';
import type { SkillCandidate } from '../schemas/reflection.js';
import type { SkillStore } from './store.js';
import { Bm25Index, skillTextParts } from './bm25.js';

export interface RegistryOptions {
  /** Max versions retained per skill (older pruned on update). */
  maxVersionsPerSkill?: number;
  /** Auto-embed trigger+description+body head on create/update. */
  autoEmbed?: boolean;
  /** Max total skills (library capacity). */
  maxSkills?: number;
}

const DEFAULTS: Required<RegistryOptions> = {
  maxVersionsPerSkill: 10,
  autoEmbed: true,
  maxSkills: 2000,
};

/** A skill + its active body, as returned by registry getters. */
export interface ResolvedSkill {
  entry: SkillEntry;
  activeVersion: number;
  body: string;
}

export class SkillRegistry {
  private readonly opts: Required<RegistryOptions>;
  private readonly bm25 = new Bm25Index();
  private loaded = false;
  private loadPromise?: Promise<void>;
  /** Subscribable change log for tests and the L1 engine. */
  private listeners: Array<(change: RegistryChange) => void> = [];

  constructor(
    private readonly store: SkillStore,
    private readonly embeddings?: EmbeddingProvider,
    options: RegistryOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
  }

  // ---- lifecycle ------------------------------------------------------------

  /** Lazy-load the BM25 index from the store. */
  private async ensureIndexed(signal?: AbortSignal): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        const all = await this.store.list(signal);
        for (const e of all) {
          this.bm25.add(e.id, this.skillText(e));
        }
        this.loaded = true;
      })().finally(() => {
        this.loadPromise = undefined;
      });
    }
    await this.loadPromise;
  }

  /** Subscribe to registry changes; returns an unsubscribe fn. */
  onChange(fn: (change: RegistryChange) => void): () => void {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn);
    };
  }

  private emit(change: RegistryChange): void {
    for (const l of this.listeners) l(change);
  }

  private skillText(e: SkillEntry): string {
    const body = e.versions[e.versions.length - 1]?.body ?? '';
    return skillTextParts({
      name: e.metadata.name,
      trigger: e.metadata.trigger,
      description: e.metadata.description,
      body,
      tags: e.metadata.tags,
    });
  }

  // ---- create ----------------------------------------------------------------

  /**
   * Create a new (draft) skill from a validated candidate. Enforces name
   * uniqueness and library capacity. Returns the created entry.
   */
  async createFromCandidate(
    candidate: SkillCandidate,
    evidenceEpisodes: string[],
    signal?: AbortSignal,
  ): Promise<SkillEntry> {
    await this.ensureIndexed(signal);
    const existing = await this.store.byName(candidate.name, signal);
    if (existing) {
      throw new SkillValidationFailedError(`skill name '${candidate.name}' already exists`, {
        existingId: existing.id,
      });
    }
    const count = await this.store.count(signal);
    if (count >= this.opts.maxSkills) {
      throw new SkillStoreFailureError(`skill library full (${this.opts.maxSkills})`);
    }
    const now = nowIso();
    const body = candidateBody(candidate);
    const entryRaw: Record<string, unknown> = {
      id: l1Id('skill'),
      metadata: {
        name: candidate.name,
        description: candidate.description,
        trigger: candidate.trigger,
        taskType: candidate.taskType,
        tags: candidate.tags,
        origin: 'extraction' as const,
        subskillIds: [],
        mergedFrom: [],
        isMeta: false,
        author: 'l1-reflector',
        schemaVersion: 1,
      },
      status: 'draft' as SkillStatus,
      version: 1,
      versions: [
        {
          version: 1,
          body,
          createdAt: now,
          evidenceEpisodes,
          changelog: 'initial version from reflection',
          digest: contentDigest(body),
        },
      ],
      usage: {},
      embedding: [],
      epoch: 0,
      createdAt: now,
      updatedAt: now,
    };
    const entry = this.validateEntry(entryRaw);
    if (this.opts.autoEmbed && this.embeddings) {
      entry.embedding = await this.embed(entry, signal);
    }
    await this.store.insert(entry, signal);
    this.bm25.add(entry.id, this.skillText(entry));
    this.emit({ type: 'created', skillId: entry.id, name: entry.metadata.name });
    return entry;
  }

  /** Create a manual/meta skill directly (SAGE 'manual' origin; meta-skills for Skill∞). */
  async createManual(
    metadata: Partial<Omit<SkillMetadata, 'origin' | 'schemaVersion'>> &
      Pick<SkillMetadata, 'name' | 'description' | 'trigger'> & { origin?: SkillMetadata['origin'] },
    body: string,
    signal?: AbortSignal,
  ): Promise<SkillEntry> {
    await this.ensureIndexed(signal);
    const existing = await this.store.byName(metadata.name, signal);
    if (existing) {
      throw new SkillValidationFailedError(`skill name '${metadata.name}' already exists`);
    }
    const now = nowIso();
    const fullMetadata: SkillMetadata = {
      taskType: undefined,
      tags: [],
      subskillIds: [],
      mergedFrom: [],
      isMeta: false,
      author: 'manual',
      metaOperation: undefined,
      ...metadata,
      origin: metadata.origin ?? 'manual',
      schemaVersion: 1,
    };
    const entryRaw: Record<string, unknown> = {
      id: l1Id('skill'),
      metadata: fullMetadata,
      status: 'active' as SkillStatus,
      version: 1,
      versions: [
        {
          version: 1,
          body,
          createdAt: now,
          evidenceEpisodes: [],
          changelog: 'manual creation',
          digest: contentDigest(body),
        },
      ],
      usage: {},
      embedding: [],
      epoch: 0,
      createdAt: now,
      updatedAt: now,
    };
    const entry = this.validateEntry(entryRaw);
    if (this.opts.autoEmbed && this.embeddings) {
      entry.embedding = await this.embed(entry, signal);
    }
    await this.store.insert(entry, signal);
    this.bm25.add(entry.id, this.skillText(entry));
    this.emit({ type: 'created', skillId: entry.id, name: entry.metadata.name });
    return entry;
  }

  // ---- read ------------------------------------------------------------------

  /** Fetch an entry by id; throws SkillNotFoundError when missing. */
  async get(id: string, signal?: AbortSignal): Promise<SkillEntry> {
    return this.store.get(id, signal);
  }

  /** Fetch an entry by id, or null when absent (soft lookup for services). */
  async find(id: string, signal?: AbortSignal): Promise<SkillEntry | null> {
    return this.store.find(id, signal);
  }

  /** Resolve a skill to its active body (throws when missing). */
  async resolve(id: string, signal?: AbortSignal): Promise<ResolvedSkill> {
    const entry = await this.store.get(id, signal);
    const v = entry.versions.find((x) => x.version === entry.version) ?? entry.versions[entry.versions.length - 1];
    return { entry, activeVersion: v.version, body: v.body };
  }

  async byName(name: string, signal?: AbortSignal): Promise<SkillEntry | null> {
    return this.store.byName(name, signal);
  }

  async list(signal?: AbortSignal): Promise<SkillEntry[]> {
    return this.store.list(signal);
  }

  /** List by status, excluding deprecated/merged unless asked. */
  async listActive(signal?: AbortSignal): Promise<SkillEntry[]> {
    const all = await this.store.list(signal);
    return all.filter((e) => e.status === 'active' || e.status === 'draft');
  }

  async count(signal?: AbortSignal): Promise<number> {
    return this.store.count(signal);
  }

  // ---- versioning ------------------------------------------------------------

  /**
   * Add a new version of a skill (SAGE Update op storage path). Optimistic
   * concurrency on `expectedVersion`. Prunes versions beyond maxVersions.
   */
  async addVersion(
    id: string,
    body: string,
    changelog: string,
    evidenceEpisodes: string[],
    expectedVersion: number,
    signal?: AbortSignal,
  ): Promise<SkillEntry> {
    const entry = await this.store.get(id, signal);
    if (entry.version !== expectedVersion) {
      throw new SkillVersionConflictErrorShim(id, expectedVersion, entry.version);
    }
    const now = nowIso();
    const newVersion = entry.version + 1;
    if (contentDigest(body) === entry.versions[entry.versions.length - 1].digest) {
      return entry; // no-op update: identical body
    }
    const versions = [
      ...entry.versions,
      {
        version: newVersion,
        body,
        createdAt: now,
        evidenceEpisodes,
        changelog: changelog.slice(0, 2000),
        digest: contentDigest(body),
      },
    ];
    const pruned =
      versions.length > this.opts.maxVersionsPerSkill ? versions.slice(versions.length - this.opts.maxVersionsPerSkill) : versions;
    const updated: SkillEntry = this.validateEntry({
      ...entry,
      version: newVersion,
      versions: pruned,
      updatedAt: now,
      epoch: entry.epoch + 1,
    });
    if (this.opts.autoEmbed && this.embeddings) {
      updated.embedding = await this.embed(updated, signal);
    }
    await this.store.put(updated, signal);
    this.bm25.add(updated.id, this.skillText(updated));
    this.emit({ type: 'updated', skillId: id, name: updated.metadata.name, version: newVersion });
    return updated;
  }

  /**
   * Lifecycle archive (EDGE soft delete): deprecate without a replacement
   * pointer, recording the archival reason in the changelog field instead.
   */
  async archive(id: string, reason: string, signal?: AbortSignal): Promise<SkillEntry> {
    const entry = await this.store.get(id, signal);
    const updated = this.validateEntry({
      ...entry,
      status: 'deprecated' as SkillStatus,
      supersededBy: undefined,
      updatedAt: nowIso(),
    });
    await this.store.put(updated, signal);
    this.emit({ type: 'status', skillId: id, name: updated.metadata.name, status: 'deprecated', reason });
    return updated;
  }

  /** Transition skill status (draft -> active, etc.) with guard rules. */
  async setStatus(id: string, status: SkillStatus, supersededBy?: string, signal?: AbortSignal): Promise<SkillEntry> {
    const entry = await this.store.get(id, signal);
    if (status === 'merged' && !supersededBy) {
      throw new SkillValidationFailedError('merged requires a supersededBy pointer');
    }
    if (status === 'deprecated' && !supersededBy) {
      // Manual deprecation must state what replaces the skill; lifecycle
      // archiving (EDGE) uses archive() which records the reason instead.
      throw new SkillValidationFailedError('deprecated requires a supersededBy pointer');
    }
    const updated = this.validateEntry({
      ...entry,
      status,
      supersededBy: status === 'active' || status === 'draft' ? undefined : supersededBy,
      updatedAt: nowIso(),
    });
    await this.store.put(updated, signal);
    this.emit({ type: 'status', skillId: id, name: updated.metadata.name, status });
    return updated;
  }

  /**
   * Delete a skill outright (EDGE hard-delete path). Deleting a parent leaves
   * subskill links dangling; callers should use composition.decompose first.
   */
  async delete(id: string, signal?: AbortSignal): Promise<boolean> {
    const removed = await this.store.delete(id, signal);
    if (removed) {
      this.bm25.remove(id);
      this.emit({ type: 'deleted', skillId: id, name: id });
    }
    return removed;
  }

  /** Persist usage-stat mutations made by the Usage op. */
  async put(entry: SkillEntry, signal?: AbortSignal): Promise<void> {
    const validated = this.validateEntry(entry as unknown as Record<string, unknown>);
    await this.store.put(validated, signal);
  }

  /**
   * Insert an entry under its ORIGINAL identity (snapshot restore / import).
   * Unlike put(), the id need not already exist; an existing id is overwritten.
   */
  async restoreEntry(entry: SkillEntry, signal?: AbortSignal): Promise<void> {
    const validated = this.validateEntry(entry as unknown as Record<string, unknown>);
    const existing = await this.store.find(validated.id, signal);
    if (existing) await this.store.put(validated, signal);
    else await this.store.insert(validated, signal);
    this.bm25.add(validated.id, this.skillText(validated));
    this.emit({
      type: existing ? 'updated' : 'created',
      skillId: validated.id,
      name: validated.metadata.name,
      version: validated.version,
    });
  }

  /** Remove stale BM25 entry (used after merges). */
  removeFromIndex(id: string): void {
    this.bm25.remove(id);
  }

  /** Expose the lexical index to the hybrid retriever. */
  lexicalIndex(): Bm25Index {
    return this.bm25;
  }

  // ---- helpers ---------------------------------------------------------------

  private async embed(entry: SkillEntry, signal?: AbortSignal): Promise<number[]> {
    if (!this.embeddings) return [];
    const body = entry.versions[entry.versions.length - 1]?.body ?? '';
    const res = await this.embeddings.embed(
      [`${entry.metadata.trigger}\n${entry.metadata.description}\n${body.slice(0, 800)}`],
      signal,
    );
    return res.ok && res.value.length === 1 ? res.value[0] : [];
  }

  private validateEntry(raw: Record<string, unknown>): SkillEntry {
    const res = SkillEntrySchema.safeParse(raw);
    if (!res.success) {
      throw new SkillValidationFailedError(
        `skill entry invalid: ${res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      );
    }
    return res.data;
  }
}

/** Wrap a skill candidate's procedure into a markdown body (skill.md style). */
export function candidateBody(candidate: SkillCandidate): string {
  return [
    `# Skill: ${candidate.name}`,
    '',
    `**Description.** ${candidate.description}`,
    '',
    `## Trigger`,
    candidate.trigger,
    '',
    `## Procedure`,
    candidate.procedure,
    '',
    `## Tags`,
    candidate.tags.join(', ') || '(none)',
  ].join('\n');
}

/** Registry change event (observability + engine hooks). */
export interface RegistryChange {
  type: 'created' | 'updated' | 'status' | 'deleted';
  skillId: string;
  name: string;
  version?: number;
  status?: SkillStatus;
  /** Archival reason for EDGE soft deletes (archive()). */
  reason?: string;
}

/** Clamped scalar used by usage statistics (kept here to avoid import cycles). */
export const clampUnit = (v: number): number => clamp(v, 0, 1);

// The registry imports the conflict error lazily to keep error module pure.
import { SkillVersionConflictError as SkillVersionConflictErrorShim } from '../errors.js';
