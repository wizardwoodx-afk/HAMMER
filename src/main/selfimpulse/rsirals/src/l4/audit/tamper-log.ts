/**
 * TamperEvidentLog — append-only, hash-chained, HMAC-signed event log for
 * L4 (variants, patches, gate decisions, rollbacks). Chain: each entry's
 * hash = sha256(prevHash + canonical(entry minus hash/signature)); the hash
 * is signed with a config-held secret so silent at-rest edits are detected.
 * Complements the safety module's AuditLog with L4-specific entry kinds.
 */
import { canonicalize } from '../../core/utils/canonical.js';
import { hmacSha256, safeEqual, sha256 } from '../../core/utils/crypto.js';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { TamperError } from '../errors.js';

/** Log entry kinds specific to harness evolution. */
export const L4_LOG_KINDS = [
  'variant-inserted',
  'variant-status',
  'patch-proposed',
  'patch-rejected',
  'patch-applied',
  'gate-decision',
  'approval-requested',
  'approval-resolved',
  'rollback-executed',
  'checkpoint-saved',
  'budget-exhausted',
] as const;
export type L4LogKind = (typeof L4_LOG_KINDS)[number];

export interface TamperEvidentEntry {
  seq: number;
  kind: L4LogKind;
  traceId: string;
  actor: string;
  payload: Record<string, string | number | boolean>;
  timestamp: number;
  prevHash: string;
  hash: string;
  signature: string;
}

export interface AppendInput {
  kind: L4LogKind;
  traceId: string;
  actor?: string;
  payload: Record<string, string | number | boolean>;
  timestamp?: number;
}

export interface VerifyResult {
  ok: boolean;
  checked: number;
  brokenAtSeq?: number;
  error?: string;
}

const GENESIS = 'GENESIS';

/**
 * JSONL-backed tamper-evident log. In-memory index + append-only file;
 * verification recomputes the full chain from disk on demand.
 */
export class TamperEvidentLog {
  private readonly path: string;
  private readonly secret: string;
  private entries: TamperEvidentEntry[] = [];
  private lastHash = GENESIS;
  private nextSeq = 0;
  private loaded = false;

  constructor(path: string, secret: string) {
    this.path = path;
    this.secret = secret;
  }

  /** Load existing log; verify silently (callers verify explicitly). */
  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    let raw: string;
    try {
      raw = await readFile(this.path, 'utf8');
    } catch {
      return;
    }
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      try {
        const entry = JSON.parse(trimmed) as TamperEvidentEntry;
        this.entries.push(entry);
        this.lastHash = entry.hash;
        this.nextSeq = entry.seq + 1;
      } catch {
        break; // torn tail write
      }
    }
  }

  /** Append one entry; assigns seq, computes chained hash + signature. */
  async append(input: AppendInput): Promise<TamperEvidentEntry> {
    await this.load();
    const unsigned = {
      seq: this.nextSeq,
      kind: input.kind,
      traceId: input.traceId,
      actor: input.actor ?? 'l4.evolution',
      payload: input.payload,
      timestamp: input.timestamp ?? Date.now(),
      prevHash: this.lastHash,
    };
    const hash = sha256(unsigned.prevHash + canonicalize(unsigned));
    const entry: TamperEvidentEntry = {
      ...unsigned,
      hash,
      signature: hmacSha256(this.secret, hash),
    };
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, canonicalize(entry) + '\n', 'utf8');
    this.entries.push(entry);
    this.lastHash = hash;
    this.nextSeq++;
    return entry;
  }

  /** All entries, in order. */
  all(): readonly TamperEvidentEntry[] {
    return this.entries;
  }

  /** Entries of one kind. */
  byKind(kind: L4LogKind): TamperEvidentEntry[] {
    return this.entries.filter((e) => e.kind === kind);
  }

  /** Find entries whose payload field matches a value. */
  find(predicate: (e: TamperEvidentEntry) => boolean): TamperEvidentEntry[] {
    return this.entries.filter(predicate);
  }

  /**
   * Full chain verification from the in-memory list: recompute every hash
   * and signature, check linkage. Tampering with any payload byte, order
   * swap, or deletion breaks the chain at the first bad entry.
   */
  verify(): VerifyResult {
    let prev = GENESIS;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i]!;
      const expectedHash = sha256(e.prevHash + canonicalize({
        seq: e.seq,
        kind: e.kind,
        traceId: e.traceId,
        actor: e.actor,
        payload: e.payload,
        timestamp: e.timestamp,
        prevHash: e.prevHash,
      }));
      if (!safeEqual(expectedHash, e.hash) || !safeEqual(e.prevHash, prev)) {
        return { ok: false, checked: i, brokenAtSeq: e.seq, error: 'hash chain mismatch' };
      }
      const expectedSig = hmacSha256(this.secret, e.hash);
      if (!safeEqual(expectedSig, e.signature)) {
        return { ok: false, checked: i, brokenAtSeq: e.seq, error: 'signature mismatch' };
      }
      prev = e.hash;
    }
    return { ok: true, checked: this.entries.length };
  }

  /** Verify-from-disk: reload then verify (detects file-level tampering). */
  async verifyFromDisk(): Promise<VerifyResult> {
    this.loaded = false;
    this.entries = [];
    this.lastHash = GENESIS;
    this.nextSeq = 0;
    await this.load();
    return this.verify();
  }

  /** Fail-closed guard: throw TamperError if the chain is broken. */
  async requireIntact(): Promise<VerifyResult> {
    const result = await this.verifyFromDisk();
    if (!result.ok) {
      throw new TamperError(`tamper-evident log integrity failure: ${result.error}`, {
        brokenAtSeq: result.brokenAtSeq,
        checked: result.checked,
      });
    }
    return result;
  }
}
