/**
 * Content-addressed blob store for harness source snapshots (DGM archive,
 * arXiv:2505.22954). File content is stored once under its sha256; variants
 * reference blobs by hash, so branching from any historical version shares
 * unchanged files for free and any byte-level tampering is detectable.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { BlobIntegrityError } from '../errors.js';

/** sha256 hex of content — also the storage key. */
function contentHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export interface BlobStoreOptions {
  /** Root directory for blob files (created on demand). */
  root: string;
  /** Shard width: blobs nest under root/ab/cd/<hash> to keep dirs small. */
  shardChars?: number;
}

export class BlobStore {
  private readonly root: string;
  private readonly shardChars: number;
  /** In-memory cache: hash -> content (hot path for archive queries). */
  private readonly cache = new Map<string, string>();

  constructor(opts: BlobStoreOptions) {
    this.root = opts.root;
    this.shardChars = opts.shardChars ?? 2;
  }

  /** Store content; returns its content hash (idempotent for equal content). */
  async put(content: string): Promise<string> {
    const hash = contentHash(content);
    const cached = this.cache.get(hash);
    if (cached !== undefined) return hash;
    const path = this.pathFor(hash);
    await mkdir(dirname(path), { recursive: true });
    // Write-if-absent: content addressing makes races benign.
    try {
      await stat(path);
    } catch {
      await writeFile(path, content, 'utf8');
    }
    this.cache.set(hash, content);
    return hash;
  }

  /** Read content by hash, verifying integrity on every disk hit. */
  async get(hash: string): Promise<string> {
    const cached = this.cache.get(hash);
    if (cached !== undefined) return cached;
    const path = this.pathFor(hash);
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch {
      throw new BlobIntegrityError(hash);
    }
    const actual = contentHash(raw);
    if (actual !== hash) {
      throw new BlobIntegrityError(hash);
    }
    this.cache.set(hash, raw);
    return raw;
  }

  /** True when the blob exists on disk or in cache. */
  async has(hash: string): Promise<boolean> {
    if (this.cache.has(hash)) return true;
    try {
      await stat(this.pathFor(hash));
      return true;
    } catch {
      return false;
    }
  }

  /** Delete a blob (maintenance only; archive records keep hashes forever). */
  async delete(hash: string): Promise<boolean> {
    this.cache.delete(hash);
    try {
      await unlink(this.pathFor(hash));
      return true;
    } catch {
      return false;
    }
  }

  /** Number of distinct blobs tracked in this session's cache. */
  get cachedCount(): number {
    return this.cache.size;
  }

  private pathFor(hash: string): string {
    const a = hash.slice(0, this.shardChars);
    const b = hash.slice(this.shardChars, this.shardChars * 2);
    return join(this.root, a, b, hash);
  }
}

/**
 * Tree digest: hash of the canonical (sorted) path->hash mapping. Two source
 * trees are equivalent iff their tree digests match (DGM binary-ish identity).
 */
export function treeDigest(fileHashes: Record<string, string>): string {
  const keys = Object.keys(fileHashes).sort();
  const canonical = keys.map((k) => `${k}:${fileHashes[k]!}`).join('\n');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
