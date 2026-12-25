/**
 * VariantArchive — the DGM (arXiv:2505.22954) versioned archive of agent
 * harness variants. Every variant is an immutable record with parent links;
 * new children may branch from ANY historical version (not just the current
 * champion) to escape dead ends. Records carry scores, eval metadata and a
 * signed lineage hash chain; persistence is JSONL + content-addressed blobs.
 */
import { canonicalize } from '../../core/utils/canonical.js';
import { hmacSha256, sha256, safeEqual } from '../../core/utils/crypto.js';
import { EventBus } from '../../core/eventbus/bus.js';
import { ValidationError, StoreError } from '../../core/errors/index.js';
import { ArchiveError, VariantNotFoundError } from '../errors.js';
import {
  ROOT_VARIANT_ID,
  ArchiveQuerySchema,
  VariantRecordSchema,
  type VariantRecord,
  type VariantStatus,
  type ArchiveQuery,
} from '../schemas.js';
import { BlobStore, treeDigest } from './blob-store.js';
import { ArchiveStore } from './archive-store.js';

export interface VariantArchiveOptions {
  /** Directory for the JSONL archive log. */
  dir: string;
  /** Directory for content-addressed source blobs. */
  blobDir: string;
  /** HMAC secret for record signatures (from config, never agent-chosen). */
  signingSecret: string;
  /** Optional event bus for lifecycle emission. */
  bus?: EventBus;
  /** Deterministic clock for tests. */
  now?: () => number;
}

export interface InsertVariantInput {
  id: string;
  name: string;
  parentId: string;
  /** Full file contents of the variant's harness source tree. */
  files: Record<string, string>;
  patches?: VariantRecord['patches'];
  scores?: VariantRecord['scores'];
  compositeScore: number;
  metadata?: VariantRecord['metadata'];
  status?: VariantStatus;
  /** Original creation timestamp (import path preserves provenance). */
  createdAt?: number;
  /** Original acceptance timestamp (import path). */
  acceptedAt?: number;
  /** Original rejection reason (import path). */
  rejectionReason?: string;
}

export interface LineageNode {
  id: string;
  parentId: string;
  generation: number;
  compositeScore: number;
  chainHash: string;
  status: VariantStatus;
}

/**
 * The archive. Storage model:
 *  - blob store: path content -> sha256 (dedup across variants)
 *  - archive store: append-only JSONL of immutable VariantRecords
 *  - in-memory index: latest revision per variant + parent/child links
 */
export class VariantArchive {
  readonly blobs: BlobStore;
  private readonly store: ArchiveStore;
  private readonly secret: string;
  private readonly bus?: EventBus;
  private readonly now: () => number;
  private initialized = false;

  constructor(opts: VariantArchiveOptions) {
    this.blobs = new BlobStore({ root: opts.blobDir });
    this.store = new ArchiveStore(opts.dir);
    this.secret = opts.signingSecret;
    this.bus = opts.bus;
    this.now = opts.now ?? Date.now;
  }

  /** Replay persisted state (idempotent). */
  async init(): Promise<void> {
    if (this.initialized) return;
    await this.store.open();
    this.initialized = true;
  }

  /** Register the root variant from a seed harness tree. */
  async registerRoot(input: { name: string; files: Record<string, string>; compositeScore?: number; metadata?: VariantRecord['metadata'] }): Promise<VariantRecord> {
    await this.init();
    if (this.store.get(ROOT_VARIANT_ID)) {
      throw new ArchiveError('root variant already registered', { rootId: ROOT_VARIANT_ID });
    }
    return this.insert({
      id: ROOT_VARIANT_ID,
      name: input.name,
      parentId: ROOT_VARIANT_ID,
      files: input.files,
      compositeScore: input.compositeScore ?? 0,
      metadata: input.metadata,
      status: 'accepted',
    });
  }

  /**
   * Insert a child variant. DGM branching: `parentId` may be ANY historical
   * variant id — the child's files are the complete tree, so branching from
   * an old version escapes dead-end subtrees without un-doing anything.
   */
  async insert(input: InsertVariantInput): Promise<VariantRecord> {
    await this.init();
    const isRoot = input.id === ROOT_VARIANT_ID && input.parentId === ROOT_VARIANT_ID;
    const parent = isRoot ? null : this.store.get(input.parentId);
    if (!parent && !isRoot) throw new VariantNotFoundError(input.parentId);
    if (this.store.get(input.id)) {
      throw new ArchiveError(`variant id already exists: ${input.id}`, { variantId: input.id });
    }
    if (!isRoot && input.id === ROOT_VARIANT_ID) {
      throw new ArchiveError('root variant cannot have a parent other than itself');
    }
    if (Object.keys(input.files).length === 0) {
      throw new ValidationError('variant must contain at least one file');
    }

    // Store all file contents content-addressed; unchanged files dedup.
    const fileHashes: Record<string, string> = {};
    for (const [path, content] of Object.entries(input.files)) {
      fileHashes[path] = await this.blobs.put(content);
    }
    const treeHash = treeDigest(fileHashes);
    const generation = isRoot ? 0 : parent!.record.generation + 1;

    const record: VariantRecord = VariantRecordSchema.parse({
      id: input.id,
      name: input.name,
      status: input.status ?? 'proposed',
      parentId: input.parentId,
      generation,
      patches: input.patches ?? [],
      fileHashes,
      treeHash,
      scores: input.scores ?? [],
      compositeScore: input.compositeScore,
      metadata: input.metadata ?? {},
      ...(input.rejectionReason !== undefined ? { rejectionReason: input.rejectionReason } : {}),
      ...(input.acceptedAt !== undefined ? { acceptedAt: input.acceptedAt } : {}),
      chainHash: '0'.repeat(64), // placeholder; replaced by sign() below
      signature: '0'.repeat(64), // placeholder; replaced by sign() below
      createdAt: input.createdAt ?? this.now(),
    });
    const signed = this.sign(record, isRoot ? 'GENESIS' : parent!.record.chainHash);
    await this.store.append(signed);
    this.bus?.publish('l4.archive.inserted', {
      variantId: signed.id,
      parentId: signed.parentId,
      generation: signed.generation,
      compositeScore: signed.compositeScore,
      status: signed.status,
    }, { skipValidation: true, meta: { source: 'l4.archive', traceId: `l4-${signed.id}` } });
    return signed;
  }

  /** Transition a variant's status by appending a successor revision. */
  async setStatus(variantId: string, status: VariantStatus, extra?: { rejectionReason?: string; scores?: VariantRecord['scores']; compositeScore?: number; acceptedAt?: number }): Promise<VariantRecord> {
    await this.init();
    const cur = this.store.get(variantId);
    if (!cur) throw new VariantNotFoundError(variantId);
    const next: VariantRecord = {
      ...cur.record,
      status,
      ...(extra?.rejectionReason !== undefined ? { rejectionReason: extra.rejectionReason } : {}),
      ...(extra?.scores !== undefined ? { scores: extra.scores } : {}),
      ...(extra?.compositeScore !== undefined ? { compositeScore: extra.compositeScore } : {}),
      ...(extra?.acceptedAt !== undefined ? { acceptedAt: extra.acceptedAt } : {}),
    };
    // Re-sign against the parent's chain hash (chain position is determined by
    // lineage, so status revisions stay verifiable by verifyIntegrity()).
    const parentChainHash = cur.record.id === ROOT_VARIANT_ID && cur.record.parentId === ROOT_VARIANT_ID
      ? cur.record.chainHash // root: sign() maps this id pair to GENESIS anyway
      : (this.store.get(cur.record.parentId)?.record.chainHash ?? cur.record.chainHash);
    const signed = this.sign(next, parentChainHash);
    await this.store.append(signed);
    this.bus?.publish('l4.archive.status', { variantId, status }, { skipValidation: true, meta: { source: 'l4.archive', traceId: `l4-${variantId}` } });
    return signed;
  }

  /**
   * Lineage hash chain: chainHash(child) = sha256(chainHash(parent) +
   * canonical(record minus chainHash/signature)). Root's parent contribution
   * is the literal 'GENESIS'.
   */
  private sign(record: VariantRecord, parentChainHash: string): VariantRecord {
    const unsigned = { ...record };
    delete (unsigned as Partial<VariantRecord>).chainHash;
    delete (unsigned as Partial<VariantRecord>).signature;
    const prevHash = record.parentId === ROOT_VARIANT_ID && record.id === ROOT_VARIANT_ID
      ? 'GENESIS'
      : parentChainHash;
    const chainHash = sha256(prevHash + canonicalize(unsigned));
    const signature = hmacSha256(this.secret, chainHash);
    return { ...record, chainHash, signature };
  }

  /** Latest record for a variant. */
  async get(variantId: string): Promise<VariantRecord | null> {
    await this.init();
    const line = this.store.get(variantId);
    return line ? line.record : null;
  }

  /** Get-or-throw convenience for loop code. */
  async require(variantId: string): Promise<VariantRecord> {
    const v = await this.get(variantId);
    if (!v) throw new VariantNotFoundError(variantId);
    return v;
  }

  /** All revisions of a variant, oldest first. */
  async revisions(variantId: string): Promise<VariantRecord[]> {
    await this.init();
    return this.store.revisionsOf(variantId).map((l) => l.record);
  }

  /**
   * Verify the full lineage hash chain + signatures of every stored record.
   * Tampering with any field (score, files, status, parent) breaks the chain.
   */
  async verifyIntegrity(): Promise<{ ok: boolean; brokenAt?: string; error?: string; checked: number }> {
    await this.init();
    let checked = 0;
    for (const line of this.store.all()) {
      // recompute chain hash from the stored parent chain
      const record = line.record;
      const unsigned = { ...record } as Partial<VariantRecord>;
      delete unsigned.chainHash;
      delete unsigned.signature;
      const parentRecord = record.parentId === record.id && record.id === ROOT_VARIANT_ID
        ? null
        : this.store.get(record.parentId)?.record;
      if (record.parentId !== ROOT_VARIANT_ID || record.id !== ROOT_VARIANT_ID) {
        if (!parentRecord) {
          return { ok: false, brokenAt: record.id, error: `missing parent ${record.parentId}`, checked };
        }
      }
      const prevHash = parentRecord ? parentRecord.chainHash : 'GENESIS';
      const expected = sha256(prevHash + canonicalize(unsigned));
      if (!safeEqual(expected, record.chainHash)) {
        return { ok: false, brokenAt: record.id, error: 'chain hash mismatch', checked };
      }
      const expectedSig = hmacSha256(this.secret, record.chainHash);
      if (!safeEqual(expectedSig, record.signature)) {
        return { ok: false, brokenAt: record.id, error: 'signature mismatch', checked };
      }
      checked++;
    }
    return { ok: true, checked };
  }

  /** Reconstruct the full file tree of a variant from the blob store. */
  async materialize(variantId: string): Promise<Record<string, string>> {
    const record = await this.require(variantId);
    const files: Record<string, string> = {};
    for (const [path, hash] of Object.entries(record.fileHashes)) {
      files[path] = await this.blobs.get(hash);
    }
    return files;
  }

  /** Ancestor chain from a variant up to the root (inclusive), oldest first. */
  async ancestry(variantId: string): Promise<VariantRecord[]> {
    const chain: VariantRecord[] = [];
    let cur = await this.require(variantId);
    const guard = new Set<string>();
    while (true) {
      if (guard.has(cur.id)) throw new ArchiveError('cycle detected in lineage', { variantId: cur.id });
      guard.add(cur.id);
      chain.push(cur);
      if (cur.id === ROOT_VARIANT_ID) break;
      const parent = await this.get(cur.parentId);
      if (!parent) throw new VariantNotFoundError(cur.parentId, { childId: cur.id });
      cur = parent;
    }
    return chain.reverse();
  }

  /** Direct children of a variant (latest revisions only; excludes self). */
  async children(variantId: string): Promise<VariantRecord[]> {
    await this.init();
    return this.store
      .all()
      .map((l) => l.record)
      .filter((r) => r.parentId === variantId && r.id !== variantId);
  }

  /** All descendants (transitive), breadth-first. */
  async descendants(variantId: string): Promise<VariantRecord[]> {
    const out: VariantRecord[] = [];
    const frontier = await this.children(variantId);
    const seen = new Set(frontier.map((r) => r.id));
    while (frontier.length > 0) {
      const next = frontier.shift()!;
      out.push(next);
      for (const child of await this.children(next.id)) {
        if (!seen.has(child.id)) {
          seen.add(child.id);
          frontier.push(child);
        }
      }
    }
    return out;
  }

  /** Best accepted (or any) variant by composite score. */
  async champion(): Promise<VariantRecord | null> {
    await this.init();
    const all = this.store.all().map((l) => l.record);
    const accepted = all.filter((r) => r.status === 'accepted');
    const pool = accepted.length > 0 ? accepted : all;
    if (pool.length === 0) return null;
    return pool.reduce((best, r) => (r.compositeScore > best.compositeScore ? r : best));
  }

  /**
   * Query + browse the archive. Ordering/pagination over latest revisions.
   */
  async query(q: Partial<ArchiveQuery>): Promise<VariantRecord[]> {
    await this.init();
    const parsed = ArchiveQuerySchema.parse(q ?? {});
    let rows = this.store.all().map((l) => l.record);
    if (parsed.status) rows = rows.filter((r) => r.status === parsed.status);
    if (parsed.parentId) rows = rows.filter((r) => r.parentId === parsed.parentId);
    if (parsed.minGeneration !== undefined) rows = rows.filter((r) => r.generation >= parsed.minGeneration!);
    if (parsed.maxGeneration !== undefined) rows = rows.filter((r) => r.generation <= parsed.maxGeneration!);
    if (parsed.minCompositeScore !== undefined) rows = rows.filter((r) => r.compositeScore >= parsed.minCompositeScore!);
    if (parsed.search) {
      const needle = parsed.search.toLowerCase();
      rows = rows.filter(
        (r) =>
          r.name.toLowerCase().includes(needle) ||
          Object.values(r.metadata).some((v) => typeof v === 'string' && v.toLowerCase().includes(needle)),
      );
    }
    const dir = parsed.orderDir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      if (parsed.orderBy === 'createdAt') return (a.createdAt - b.createdAt) * dir;
      if (parsed.orderBy === 'generation') return (a.generation - b.generation) * dir;
      return (a.compositeScore - b.compositeScore) * dir;
    });
    return rows.slice(parsed.offset, parsed.offset + parsed.limit);
  }

  /** Archive statistics for dashboards + stagnation analysis. */
  async stats(): Promise<{
    total: number;
    byStatus: Record<VariantStatus, number>;
    maxGeneration: number;
    bestComposite: number;
    meanComposite: number;
  }> {
    await this.init();
    const all = this.store.all().map((l) => l.record);
    const byStatus = Object.fromEntries(
      (['proposed', 'evaluating', 'accepted', 'rejected', 'rolled-back'] as VariantStatus[]).map((s) => [s, 0]),
    ) as Record<VariantStatus, number>;
    for (const r of all) byStatus[r.status]++;
    const scores = all.map((r) => r.compositeScore);
    return {
      total: all.length,
      byStatus,
      maxGeneration: all.reduce((m, r) => Math.max(m, r.generation), 0),
      bestComposite: scores.length > 0 ? Math.max(...scores) : 0,
      meanComposite: scores.length > 0 ? scores.reduce((a, s) => a + s, 0) / scores.length : 0,
    };
  }

  /** Persistence layer access (for rollback + audit tooling). */
  get rawStore(): ArchiveStore {
    if (!this.initialized) throw new StoreError('archive not initialized; call init() first');
    return this.store;
  }
}
