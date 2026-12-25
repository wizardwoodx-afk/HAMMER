/**
 * SelfImpulse Enterprise Agent Platform
 * src/security/secure-workspace.ts
 *
 * Secured workspace: every artifact an agent writes to local disk is
 * AES-256-GCM encrypted with per-file DEKs, wrapped by the tenant KEK,
 * and AAD-bound to (tenant, agent, file path). Plaintext never touches
 * the filesystem. Workspaces are per-agent: one agent cannot read
 * another's files even within the same tenant, unless the orchestrator
 * explicitly forwards an artifact reference (context isolation).
 *
 * Also provides: path-traversal defense, size quotas, integrity
 * verification on read, and manifest-based erasure (Right-to-Erasure can
 * enumerate every file an agent created).
 */

import { encryptString, decryptString, envelopeIntegrityCheck, buildAad, type EncryptedEnvelope } from './crypto/aes256gcm.js';
import { sha256Hex } from './crypto/hash.js';
import type { DataClass } from '../core/types.js';

export interface WorkspaceFileMeta {
  path: string;
  agentId: string;
  tenantId: string;
  classification: DataClass;
  byteLength: number;
  contentHash: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface WriteOptions {
  classification?: DataClass;
  overwrite?: boolean;
}

export type WorkspaceResult<T> = { ok: true; value: T } | { ok: false; error: WorkspaceError };

export interface WorkspaceError {
  code: 'PATH_INVALID' | 'NOT_FOUND' | 'QUOTA_EXCEEDED' | 'INTEGRITY_FAILURE' | 'ALREADY_EXISTS' | 'WRONG_AGENT';
  message: string;
}

/** Per-agent storage quota in bytes (default 256 MB). */
export const DEFAULT_QUOTA_BYTES = 256 * 1024 * 1024;

/**
 * In-memory encrypted workspace with a pluggable persistence sink
 * (bind to a filesystem driver or object store in production; the
 * encryption boundary stays identical).
 */
export class SecureWorkspace {
  private readonly files = new Map<string, { envelope: EncryptedEnvelope; meta: WorkspaceFileMeta }>();
  private readonly kek: Buffer;
  private readonly kekId: string;
  private readonly quotaBytes: number;
  private usageBytes = 0;

  constructor(kek: Buffer, kekId: string, quotaBytes: number = DEFAULT_QUOTA_BYTES) {
    if (kek.length !== 32) throw new Error('Workspace KEK must be 32 bytes');
    this.kek = kek;
    this.kekId = kekId;
    this.quotaBytes = quotaBytes;
  }

  /** Write (encrypt) a file for one agent. */
  write(tenantId: string, agentId: string, path: string, content: string, options: WriteOptions = {}): WorkspaceResult<WorkspaceFileMeta> {
    const pathCheck = validateWorkspacePath(path);
    if (!pathCheck.ok) return { ok: false, error: { code: 'PATH_INVALID', message: pathCheck.message ?? 'invalid path' } };

    const existing = this.files.get(this.key(tenantId, path));
    if (existing && !options.overwrite) {
      return { ok: false, error: { code: 'ALREADY_EXISTS', message: `file exists: ${path}` } };
    }
    if (existing && existing.meta.agentId !== agentId) {
      return { ok: false, error: { code: 'WRONG_AGENT', message: 'file owned by another agent' } };
    }
    const byteLength = Buffer.byteLength(content, 'utf8');
    if (this.usageBytes + byteLength > this.quotaBytes) {
      return { ok: false, error: { code: 'QUOTA_EXCEEDED', message: `quota ${this.quotaBytes} bytes exceeded` } };
    }

    const aad = buildAad(tenantId, `${agentId}:${path}`, 'workspace-file');
    const envelope = encryptString(content, this.kek, this.kekId, aad);
    const now = Date.now();
    const meta: WorkspaceFileMeta = {
      path,
      agentId,
      tenantId,
      classification: options.classification ?? 'internal',
      byteLength,
      contentHash: sha256Hex(content),
      createdAtMs: existing?.meta.createdAtMs ?? now,
      updatedAtMs: now,
    };
    if (existing) this.usageBytes -= existing.meta.byteLength;
    this.files.set(this.key(tenantId, path), { envelope, meta });
    this.usageBytes += byteLength;
    return { ok: true, value: meta };
  }

  /** Read (decrypt + integrity-verify) a file. */
  read(tenantId: string, agentId: string, path: string): WorkspaceResult<string> {
    const pathCheck = validateWorkspacePath(path);
    if (!pathCheck.ok) return { ok: false, error: { code: 'PATH_INVALID', message: pathCheck.message ?? 'invalid path' } };
    const entry = this.files.get(this.key(tenantId, path));
    if (!entry) return { ok: false, error: { code: 'NOT_FOUND', message: `no such file: ${path}` } };
    if (entry.meta.agentId !== agentId) {
      return { ok: false, error: { code: 'WRONG_AGENT', message: 'workspace isolation: file belongs to another agent' } };
    }
    const integrity = envelopeIntegrityCheck(entry.envelope);
    if (!integrity.ok) {
      return { ok: false, error: { code: 'INTEGRITY_FAILURE', message: `envelope damaged: ${integrity.reason}` } };
    }
    try {
      const content = decryptString(entry.envelope, this.kek, this.kekId, buildAad(tenantId, `${agentId}:${path}`, 'workspace-file'));
      if (sha256Hex(content) !== entry.meta.contentHash) {
        return { ok: false, error: { code: 'INTEGRITY_FAILURE', message: 'content hash mismatch after decrypt' } };
      }
      return { ok: true, value: content };
    } catch (cause) {
      return { ok: false, error: { code: 'INTEGRITY_FAILURE', message: `decrypt failed: ${(cause as Error).message}` } };
    }
  }

  /** List an agent's files (metadata only). */
  list(tenantId: string, agentId: string): readonly WorkspaceFileMeta[] {
    const out: WorkspaceFileMeta[] = [];
    for (const entry of this.files.values()) {
      if (entry.meta.tenantId === tenantId && entry.meta.agentId === agentId) {
        out.push({ ...entry.meta });
      }
    }
    return out;
  }

  /** Delete a file (for erasure and cleanup). */
  delete(tenantId: string, agentId: string, path: string): boolean {
    const key = this.key(tenantId, path);
    const entry = this.files.get(key);
    if (!entry || entry.meta.agentId !== agentId) return false;
    this.usageBytes -= entry.meta.byteLength;
    this.files.delete(key);
    return true;
  }

  /** Erase every file an agent created (agent teardown / GDPR erasure). */
  eraseAgent(tenantId: string, agentId: string): number {
    let erased = 0;
    for (const [key, entry] of this.files) {
      if (entry.meta.tenantId === tenantId && entry.meta.agentId === agentId) {
        this.usageBytes -= entry.meta.byteLength;
        this.files.delete(key);
        erased += 1;
      }
    }
    return erased;
  }

  /** Erase by tenant (full offboarding kill switch). */
  eraseTenant(tenantId: string): number {
    let erased = 0;
    for (const [key, entry] of this.files) {
      if (entry.meta.tenantId === tenantId) {
        this.usageBytes -= entry.meta.byteLength;
        this.files.delete(key);
        erased += 1;
      }
    }
    return erased;
  }

  /** Usage stats. */
  stats(): { fileCount: number; usageBytes: number; quotaBytes: number } {
    return { fileCount: this.files.size, usageBytes: this.usageBytes, quotaBytes: this.quotaBytes };
  }

  /** Manifest of all stored files (erasure registry input). */
  manifest(tenantId?: string): readonly WorkspaceFileMeta[] {
    const out: WorkspaceFileMeta[] = [];
    for (const entry of this.files.values()) {
      if (!tenantId || entry.meta.tenantId === tenantId) out.push({ ...entry.meta });
    }
    return out;
  }

  private key(tenantId: string, path: string): string {
    return `${tenantId}::${path}`;
  }
}

/**
 * Path validation: absolute-looking, traversal (`..`), null bytes and
 * windows drive letters are rejected. Agents may only use relative,
 * POSIX-style, normalized paths under their own workspace root.
 */
export function validateWorkspacePath(path: string): { ok: boolean; message?: string } {
  if (path.length === 0) return { ok: false, message: 'empty path' };
  if (path.length > 512) return { ok: false, message: 'path too long' };
  if (path.includes('\0')) return { ok: false, message: 'null byte in path' };
  if (path.startsWith('/') || path.startsWith('\\')) return { ok: false, message: 'absolute paths not allowed' };
  if (/^[A-Za-z]:/.test(path)) return { ok: false, message: 'windows drive paths not allowed' };
  const segments = path.split(/[\\/]/);
  for (const segment of segments) {
    if (segment === '..') return { ok: false, message: 'traversal segments not allowed' };
    if (segment === '' && segments.length > 1) return { ok: false, message: 'empty path segment' };
    if (segment === '.' ) continue;
    if (!/^[A-Za-z0-9._@ -]+$/.test(segment)) {
      return { ok: false, message: `illegal characters in segment: ${segment.slice(0, 24)}` };
    }
  }
  if (path.endsWith('.') || path.includes('..')) return { ok: false, message: 'suspicious path suffix' };
  return { ok: true };
}

/** Quota computation helper for tests and reporting. */
export function quotaPercentUsed(usageBytes: number, quotaBytes: number): number {
  if (quotaBytes <= 0) return 100;
  return Math.round((usageBytes / quotaBytes) * 10_000) / 100;
}
