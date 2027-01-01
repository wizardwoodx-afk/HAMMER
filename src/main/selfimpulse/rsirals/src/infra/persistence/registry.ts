/**
 * StoreRegistry: composition of all persistent stores for L1–L4 + safety
 * over a shared data dir, binding core Store/AppendLog contracts to concrete
 * JSONL or embedded-DB implementations, with erasure-aware delete hooks
 * (safety `ErasableStore`-compatible: locate/purge by subjectId).
 */
import path from 'node:path';
import { JsonlStore, type JsonlStoreHooks } from './jsonl-store.js';
import { JsonlAppendLog } from './append-log.js';
import { DocumentStore } from './document-store.js';

export type StoreBackend = 'jsonl' | 'sqlite-file';

export interface StoreRegistryOptions {
  dataDir: string;
  backend?: StoreBackend;
  fsyncPerAppend?: boolean;
  rotationBytes?: number;
  /** Invoked on any destructive op (erasure audit trail). */
  onErasure?(store: string, id: string, reason: 'user-delete' | 'erasure'): Promise<void> | void;
  /** Optional veto hook: return true to block the deletion. */
  onDeleteVeto?(store: string, id: string): Promise<boolean> | boolean;
}

/** The set of typed stores exposed to the runtime composition root. */
/** Documents stored by the registry: `id` required, arbitrary extra fields. */
export type RegistryDoc = { id: string } & Record<string, unknown>;
/** Append-log entry shape for registry-owned logs. */
export interface RegistryLogEntry {
  kind: string;
  seq?: number;
}

export interface RegistryStores {
  /** L1: episodes, skills, reflections, memory entries, journal. */
  episodes: JsonlStore<RegistryDoc>;
  skills: DocumentStore<RegistryDoc>;
  reflections: JsonlStore<RegistryDoc>;
  memory: JsonlStore<RegistryDoc>;
  reflectionJournal: JsonlAppendLog<RegistryLogEntry>;
  /** L2: rollouts, experience buffer, update ledger. */
  rollouts: JsonlStore<RegistryDoc>;
  experience: JsonlStore<RegistryDoc>;
  updateLedger: JsonlAppendLog<RegistryLogEntry>;
  /** L3: team episodes, workflow archive, champions. */
  teamEpisodes: JsonlStore<RegistryDoc>;
  workflowArchive: DocumentStore<RegistryDoc>;
  champions: JsonlStore<RegistryDoc>;
  /** L4: variant archive metadata, decision log. */
  variants: JsonlStore<RegistryDoc>;
  decisions: JsonlAppendLog<RegistryLogEntry>;
  /** Safety: approvals (kv-doc) + run history is scheduler-owned. */
  approvals: JsonlStore<RegistryDoc>;
}

/** Every registered store with its logical name (for erasure iteration). */
const STORE_NAMES = [
  'episodes', 'skills', 'reflections', 'memory', 'rollouts', 'experience',
  'teamEpisodes', 'workflowArchive', 'champions', 'variants', 'approvals',
] as const;

type StoreName = (typeof STORE_NAMES)[number];

/** Logical store file names. */
const FILES: Record<StoreName, string> = {
  episodes: 'l1/episodes.jsonl',
  skills: 'l1/skills.jsonl',
  reflections: 'l1/reflections.jsonl',
  memory: 'l1/memory.jsonl',
  rollouts: 'l2/rollouts.jsonl',
  experience: 'l2/experience.jsonl',
  teamEpisodes: 'l3/team-episodes.jsonl',
  workflowArchive: 'l3/workflow-archive.jsonl',
  champions: 'l3/champions.jsonl',
  variants: 'l4/variants.jsonl',
  approvals: 'safety/approvals.jsonl',
};

/** Log file names (AppendLog-backed). */
const LOG_FILES = {
  reflectionJournal: 'l1/reflection-journal.jsonl',
  updateLedger: 'l2/update-ledger.jsonl',
  decisions: 'l4/decisions.jsonl',
} as const;

/**
 * Erasure subject registry: maps a subjectId (user/subject reference) to the
 * record ids containing its data, so `purgeSubject` can sweep every store.
 */
export class StoreRegistry {
  readonly backend: StoreBackend;
  private readonly stores = new Map<StoreName, JsonlStore<RegistryDoc> | DocumentStore<RegistryDoc>>();
  readonly logs: {
    reflectionJournal: JsonlAppendLog<RegistryLogEntry>;
    updateLedger: JsonlAppendLog<RegistryLogEntry>;
    decisions: JsonlAppendLog<RegistryLogEntry>;
  };
  readonly episodes: JsonlStore<RegistryDoc>;
  readonly skills: DocumentStore<RegistryDoc>;
  readonly reflections: JsonlStore<RegistryDoc>;
  readonly memory: JsonlStore<RegistryDoc>;
  readonly rollouts: JsonlStore<RegistryDoc>;
  readonly experience: JsonlStore<RegistryDoc>;
  readonly teamEpisodes: JsonlStore<RegistryDoc>;
  readonly workflowArchive: DocumentStore<RegistryDoc>;
  readonly champions: JsonlStore<RegistryDoc>;
  readonly variants: JsonlStore<RegistryDoc>;
  readonly approvals: JsonlStore<RegistryDoc>;

  constructor(private readonly opts: StoreRegistryOptions) {
    this.backend = opts.backend ?? 'jsonl';
    const hooksFor = (name: string): JsonlStoreHooks => ({
      beforeDelete: async (id) => {
        // veto hook returning true blocks the deletion (delete proceeds on false/absent)
        if (!this.opts.onDeleteVeto) return true;
        return !(await this.opts.onDeleteVeto(name, id));
      },
      afterDelete: async (id, reason) => {
        await this.opts.onErasure?.(name, id, reason);
      },
    });
    const jsonl = (name: StoreName): JsonlStore<RegistryDoc> => {
      if (this.stores.has(name)) return this.stores.get(name)! as JsonlStore<RegistryDoc>;
      const s = new JsonlStore<RegistryDoc>({
        file: path.join(opts.dataDir, FILES[name]),
        fsyncPerAppend: opts.fsyncPerAppend,
        rotationBytes: opts.rotationBytes,
        hooks: hooksFor(name),
      });
      this.stores.set(name, s);
      return s;
    };
    const doc = (name: StoreName, indexes: Array<{ field: string }>): DocumentStore<RegistryDoc> => {
      const existing = this.stores.get(name);
      if (existing instanceof DocumentStore) return existing;
      const d = new DocumentStore<RegistryDoc>({ primary: jsonl(name), indexes });
      this.stores.set(name, d);
      return d;
    };

    this.episodes = jsonl('episodes');
    this.skills = doc('skills', [{ field: 'name' }, { field: 'category' }]);
    this.reflections = jsonl('reflections');
    this.memory = jsonl('memory');
    this.rollouts = jsonl('rollouts');
    this.experience = jsonl('experience');
    this.teamEpisodes = jsonl('teamEpisodes');
    this.workflowArchive = doc('workflowArchive', [{ field: 'generation' }]);
    this.champions = jsonl('champions');
    this.variants = jsonl('variants');
    this.approvals = jsonl('approvals');

    this.logs = {
      reflectionJournal: new JsonlAppendLog({
        file: path.join(opts.dataDir, LOG_FILES.reflectionJournal),
        fsyncPerAppend: opts.fsyncPerAppend,
      }),
      updateLedger: new JsonlAppendLog({
        file: path.join(opts.dataDir, LOG_FILES.updateLedger),
        fsyncPerAppend: opts.fsyncPerAppend,
      }),
      decisions: new JsonlAppendLog({
        file: path.join(opts.dataDir, LOG_FILES.decisions),
        fsyncPerAppend: opts.fsyncPerAppend,
      }),
    };
  }

  /** Flush all handles. */
  async open(): Promise<void> {
    await Promise.all([
      this.episodes.open(), this.skills.open(), this.reflections.open(), this.memory.open(),
      this.rollouts.open(), this.experience.open(), this.teamEpisodes.open(),
      this.workflowArchive.open(), this.champions.open(), this.variants.open(),
      this.approvals.open(),
      this.logs.reflectionJournal.open(), this.logs.updateLedger.open(), this.logs.decisions.open(),
    ]);
  }

  /** Rebuild the erasure index by scanning stores for `subjectId` fields. */
  async locate(subjectId: string): Promise<string[]> {
    const locations: string[] = [];
    for (const name of STORE_NAMES) {
      const store = this.stores.get(name);
      if (!store) continue;
      const matches = await store.list((e) => {
        const rec = e as Record<string, unknown>;
        return rec.subjectId === subjectId || (rec.metadata as Record<string, unknown> | undefined)?.subjectId === subjectId;
      });
      for (const m of matches) locations.push(`${name}:${m.id}`);
    }
    return locations;
  }

  /**
   * Purge every record tagged with `subjectId` across all stores.
   * Returns per-store purge results, mirroring safety `ErasableStore`.
   */
  async purgeSubject(subjectId: string): Promise<Array<{ store: string; recordId: string; purged: boolean; fields: string[] }>> {
    const results: Array<{ store: string; recordId: string; purged: boolean; fields: string[] }> = [];
    for (const name of STORE_NAMES) {
      const store = this.stores.get(name);
      if (!store) continue;
      const matches = await store.list((e) => {
        const rec = e as Record<string, unknown>;
        return rec.subjectId === subjectId || (rec.metadata as Record<string, unknown> | undefined)?.subjectId === subjectId;
      });
      for (const m of matches) {
        const purged = await store.erase(m.id);
        results.push({ store: name, recordId: m.id, purged, fields: ['*'] });
      }
    }
    return results;
  }

  /** Flush all handles. */
  async flush(): Promise<void> {
    await Promise.all([...this.stores.values()].map((s) => s.flush()));
  }

  /** Close all handles. */
  async close(): Promise<void> {
    for (const store of this.stores.values()) await store.close();
    for (const log of Object.values(this.logs)) await log.close();
  }
}
