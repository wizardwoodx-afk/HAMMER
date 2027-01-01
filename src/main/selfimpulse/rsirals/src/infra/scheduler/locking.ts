/**
 * File-based job locking / leader election: lock files with owner tokens,
 * TTL-based expiry, heartbeat renewal, and steal-on-stale semantics so a
 * crashed leader does not wedge the system.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomHex } from '../../core/utils/crypto.js';

export interface JobLock {
  /** Owner token proving possession. */
  readonly token: string;
  readonly name: string;
  /** Release the lock (only succeeds for the owner). */
  release(): Promise<boolean>;
  /** Renew/extend the TTL (heartbeat). */
  renew(ttlMs?: number): Promise<boolean>;
}

interface LockFile {
  name: string;
  token: string;
  acquiredAt: number;
  expiresAt: number;
  owner: string;
}

export interface JobLockManagerOptions {
  /** Directory for lock files. */
  dir: string;
  /** Owner identifier (e.g. hostname+pid). */
  owner?: string;
  /** Default TTL ms (default 60s). */
  defaultTtlMs?: number;
  now?: () => number;
}

/**
 * JobLockManager: acquire/release with atomic-ish create-exclusive writes
 * (`wx` flag), TTL expiry (stale locks stealable), renewals, and a
 * `withLock` helper that runs a callback only when the lock is held.
 */
export class JobLockManager {
  private readonly dir: string;
  private readonly owner: string;
  private readonly defaultTtlMs: number;
  private readonly now: () => number;
  private held = new Map<string, JobLock>();

  constructor(opts: JobLockManagerOptions) {
    this.dir = opts.dir;
    this.owner = opts.owner ?? `node-${process.pid}-${randomHex(3)}`;
    this.defaultTtlMs = opts.defaultTtlMs ?? 60_000;
    this.now = opts.now ?? Date.now;
  }

  private lockPath(name: string): string {
    return path.join(this.dir, `${name.replace(/[^a-z0-9._-]/gi, '_')}.lock`);
  }

  /** Try to acquire; returns null when held by a live owner. */
  async acquire(name: string, ttlMs = this.defaultTtlMs): Promise<JobLock | null> {
    await fs.mkdir(this.dir, { recursive: true });
    const p = this.lockPath(name);
    const token = randomHex(12);
    const existing = await this.readLock(name);
    if (existing && existing.expiresAt > this.now() && existing.token !== token) {
      return null;
    }
    const record: LockFile = {
      name,
      token,
      acquiredAt: this.now(),
      expiresAt: this.now() + ttlMs,
      owner: this.owner,
    };
    try {
      // wx fails when the file appeared between read and write (lost race)
      await fs.writeFile(p, JSON.stringify(record), { flag: existing ? 'w' : 'wx' });
    } catch {
      return null;
    }
    const lock: JobLock = {
      token,
      name,
      release: async () => this.releaseInternal(name, token),
      renew: async (renewTtl = ttlMs) => this.renewInternal(name, token, renewTtl),
    };
    this.held.set(name, lock);
    return lock;
  }

  private async readLock(name: string): Promise<LockFile | null> {
    try {
      const raw = await fs.readFile(this.lockPath(name), 'utf8');
      return JSON.parse(raw) as LockFile;
    } catch {
      return null;
    }
  }

  private async releaseInternal(name: string, token: string): Promise<boolean> {
    this.held.delete(name);
    const existing = await this.readLock(name);
    if (!existing || existing.token !== token) return false;
    await fs.unlink(this.lockPath(name)).catch(() => undefined);
    return true;
  }

  private async renewInternal(name: string, token: string, ttlMs: number): Promise<boolean> {
    const existing = await this.readLock(name);
    if (!existing || existing.token !== token) return false;
    existing.expiresAt = this.now() + ttlMs;
    await fs.writeFile(this.lockPath(name), JSON.stringify(existing), 'utf8');
    return true;
  }

  /** True when a live (unexpired) lock exists for the job. */
  async isLocked(name: string): Promise<boolean> {
    const existing = await this.readLock(name);
    return existing !== null && existing.expiresAt > this.now();
  }

  /** Read the current lock owner (or null). */
  async lockOwner(name: string): Promise<string | null> {
    const existing = await this.readLock(name);
    return existing && existing.expiresAt > this.now() ? existing.owner : null;
  }

  /** Force-release stale (expired) locks; returns released names. */
  async releaseStale(): Promise<string[]> {
    const released: string[] = [];
    let names: string[];
    try {
      names = (await fs.readdir(this.dir)).filter((f) => f.endsWith('.lock'));
    } catch {
      return released;
    }
    for (const f of names) {
      const name = f.slice(0, -'.lock'.length);
      const existing = await this.readLock(name);
      if (existing && existing.expiresAt <= this.now()) {
        await fs.unlink(this.lockPath(name)).catch(() => undefined);
        released.push(name);
      }
    }
    return released;
  }

  /** Run `fn` while holding the lock; returns null if not acquired. */
  async withLock<T>(name: string, ttlMs: number | undefined, fn: (lock: JobLock) => Promise<T>): Promise<T | null> {
    const lock = await this.acquire(name, ttlMs ?? this.defaultTtlMs);
    if (!lock) return null;
    try {
      return await fn(lock);
    } finally {
      await lock.release();
    }
  }

  /** Currently held locks (per process view). */
  heldLocks(): string[] {
    return [...this.held.keys()];
  }
}
