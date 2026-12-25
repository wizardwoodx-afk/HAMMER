/**
 * Immutable audit log — iron rule #2. Append-only, hash-chained (each event
 * commits to prevHash), HMAC-signed at rest, periodically anchored into a
 * Merkle root. Implements the core `AuditLog` port. Storage backends are
 * pluggable via the local AppendSink port (JSONL file sink included).
 */
import { canonicalize, sha256, hmacSha256, safeEqual } from '../../core/utils/index.js';
import { AuditEventSchema, type AuditEvent, type AuditKind, type AuditSeverity } from '../../core/types/index.js';
import { AuditError } from '../../core/index.js';
import type { AuditEvent as CoreAuditEvent } from '../../core/types/index.js';
import { MerkleAnchorStore, type AuditAnchor } from './merkle-anchor.js';

export const AUDIT_GENESIS = sha256('rsirals-audit-genesis');

/** Storage sink: raw line-oriented append + read (JSONL in prod). */
export interface AppendSink {
  /** Append one canonical line; returns the number of lines stored. */
  append(line: string): Promise<number>;
  /** Read lines from index (inclusive), up to limit. */
  readFrom(index: number, limit?: number): Promise<string[]>;
  /** Total lines stored. */
  count(): Promise<number>;
}

/** In-memory sink (tests + ephemeral mode). */
export class MemoryAppendSink implements AppendSink {
  private readonly lines: string[] = [];
  async append(line: string): Promise<number> {
    this.lines.push(line);
    return this.lines.length;
  }
  async readFrom(index: number, limit?: number): Promise<string[]> {
    const slice = this.lines.slice(index, limit !== undefined ? index + limit : undefined);
    return slice;
  }
  async count(): Promise<number> {
    return this.lines.length;
  }
}

/** Input for append: everything except the integrity fields. */
export type AuditEventInput = {
  id: string;
  kind: AuditKind;
  severity: AuditSeverity;
  traceId: string;
  actor: AuditEvent['actor'];
  action: AuditEvent['action'];
  outcome: AuditEvent['outcome'];
  timestamp: number;
  /** Who/why context captured verbatim for the log. */
  reason?: string;
  context?: Record<string, unknown>;
};

/** Options for the hash-chained audit log. */
export interface AuditLogOptions {
  /** HMAC secret for at-rest tamper evidence (rotate via re-anchor). */
  secret: string;
  /** Anchor a Merkle root every N events (default 100). */
  anchorEvery?: number;
  /** Anchor store (defaults to in-memory). */
  anchors?: MerkleAnchorStore;
  /** Storage sink (defaults to memory). */
  sink?: AppendSink;
}

/** Serialized event line: the event plus the reason/context extension. */
export interface StoredAuditEvent extends CoreAuditEvent {
  reason?: string;
  context?: Record<string, unknown>;
}

/** Strip integrity fields for canonical hashing (drops undefined values). */
function canonicalPayload(e: StoredAuditEvent): Record<string, unknown> {
  const { hash: _h, signature: _s, prevHash: _p, ...rest } = e;
  return dropUndefined(rest) as Record<string, unknown>;
}

/** Recursively remove keys whose value is undefined (canonical-JSON safe). */
function dropUndefined(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(dropUndefined);
  if (v !== null && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (val !== undefined) out[k] = dropUndefined(val);
    }
    return out;
  }
  return v;
}

/**
 * HashChainedAuditLog — the production AuditLog implementation.
 * hash = sha256(prevHash + canonical(event))
 * signature = HMAC(secret, hash)
 * Appends are strictly sequential (in-process lock); the log fails CLOSED on
 * any integrity error: verifyChain() failures must stop the system.
 */
export class HashChainedAuditLog {
  private seq = 0;
  private head = AUDIT_GENESIS;
  /** Serializes appends so seq/hash assignment stays atomic. */
  private tail: Promise<unknown> = Promise.resolve();
  private readonly anchorStore: MerkleAnchorStore;
  private readonly anchorEvery: number;
  private readonly pendingForAnchor: StoredAuditEvent[] = [];

  constructor(
    private readonly opts: AuditLogOptions,
    private readonly sink: AppendSink = new MemoryAppendSink(),
  ) {
    this.anchorStore = opts.anchors ?? new MerkleAnchorStore();
    this.anchorEvery = opts.anchorEvery ?? 100;
  }

  /** Append an event; assigns seq/hash/signature atomically. */
  append(input: AuditEventInput): Promise<AuditEvent> {
    const run = this.tail.then(() => this.doAppend(input), () => this.doAppend(input));
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async doAppend(input: AuditEventInput): Promise<AuditEvent> {
    if (input.timestamp < 0 || !input.id || !input.traceId) {
      throw new AuditError('audit event missing required fields', { id: input.id });
    }
    const seq = this.seq;
    const prevHash = this.head;
    const event: StoredAuditEvent = {
      id: input.id,
      seq,
      kind: input.kind,
      severity: input.severity,
      traceId: input.traceId,
      actor: input.actor,
      action: input.action,
      outcome: input.outcome,
      timestamp: input.timestamp,
      reason: input.reason,
      context: input.context,
      prevHash,
      hash: '',
      signature: '',
    } as StoredAuditEvent;
    event.hash = sha256(prevHash + canonicalize(canonicalPayload(event)));
    event.signature = hmacSha256(this.opts.secret, event.hash);
    const parsed = AuditEventSchema.parse(event);
    await this.sink.append(canonicalize(dropUndefined(event)));
    this.seq = seq + 1;
    this.head = event.hash;
    this.pendingForAnchor.push(event);
    if (this.pendingForAnchor.length >= this.anchorEvery) await this.anchor();
    // Return the stored form INCLUDING the reason/context extensions (the
    // core schema strips unknown keys — callers need the full taxonomy).
    const merged: StoredAuditEvent = { ...parsed, reason: input.reason, context: input.context };
    return merged;
  }

  /** Seal pending events into a Merkle anchor. */
  async anchor(): Promise<{ seq: number; root: string; leaves: number }> {
    if (this.pendingForAnchor.length === 0) return { seq: this.seq - 1, root: await this.anchorStore.latestRoot(), leaves: 0 };
    const payloads = this.pendingForAnchor.map((e) => canonicalPayload(e));
    const anchor = await this.anchorStore.append({ upToSeq: this.seq - 1, at: Date.now(), payloads });
    this.pendingForAnchor.length = 0;
    return { seq: anchor.upToSeq, root: anchor.root, leaves: payloads.length };
  }

  /** Most recent anchor (null when none). */
  async latestAnchor(): Promise<AuditAnchor | null> {
    const all = await this.anchorStore.all();
    return all.length > 0 ? all[all.length - 1]! : null;
  }

  /** Read events from a sequence number (inclusive). */
  async readFrom(seq: number, limit?: number): Promise<StoredAuditEvent[]> {
    const lines = await this.sink.readFrom(seq, limit);
    const events: StoredAuditEvent[] = [];
    for (const line of lines) {
      // Preserve reason/context (schema strips unknown keys): parse for
      // validation of the core fields, then re-attach the extensions.
      const e = JSON.parse(line) as StoredAuditEvent;
      const parsed = AuditEventSchema.parse(e);
      events.push({ ...parsed, reason: e.reason, context: e.context });
    }
    return events;
  }

  /** Highest sequence (or -1 for empty). */
  async latestSeq(): Promise<number> {
    const stored = await this.sink.readFrom(0);
    return stored.length - 1;
  }

  /**
   * Verify the full chain: recompute every hash, check prevHash linkage and
   * HMAC signatures. Returns the first tampered index on failure.
   */
  async verifyChain(): Promise<{ ok: boolean; error?: string; checked: number; tamperedAt?: number }> {
    const lines = await this.sink.readFrom(0);
    let prev = AUDIT_GENESIS;
    for (let i = 0; i < lines.length; i++) {
      const e = JSON.parse(lines[i]!) as StoredAuditEvent;
      const recomputed = sha256(prev + canonicalize(canonicalPayload(e)));
      if (recomputed !== e.hash) {
        return { ok: false, error: `hash mismatch at seq ${e.seq}: stored ${e.hash.slice(0, 12)}≠computed ${recomputed.slice(0, 12)}`, checked: i, tamperedAt: e.seq };
      }
      if (e.prevHash !== prev) {
        return { ok: false, error: `prevHash broken at seq ${e.seq}`, checked: i, tamperedAt: e.seq };
      }
      const expectedSig = hmacSha256(this.opts.secret, e.hash);
      if (!safeEqual(expectedSig, e.signature)) {
        return { ok: false, error: `HMAC signature invalid at seq ${e.seq}`, checked: i, tamperedAt: e.seq };
      }
      prev = e.hash;
    }
    const anchorsOk = await this.anchorStore.verifyCoverage();
    if (!anchorsOk.ok) return { ok: false, error: `anchor verification failed: ${anchorsOk.error}`, checked: lines.length };
    return { ok: true, checked: lines.length };
  }

  /** Current chain head hash (or genesis). */
  getHead(): string {
    return this.head;
  }

  /** Inclusion proof for a stored event against its anchor (if anchored). */
  async prove(seq: number): Promise<{ anchor: AuditAnchor; offset: number; proof: Array<{ sibling: string; side: 'left' | 'right' }> } | null> {
    const lines = await this.sink.readFrom(seq, 1);
    if (lines.length === 0) return null;
    const e = JSON.parse(lines[0]!) as StoredAuditEvent;
    const anchor = await this.anchorStore.anchorFor(e.seq);
    if (!anchor) return null;
    const offset = e.seq - anchor.fromSeq;
    const proof = anchor.proofs[offset] ?? [];
    return { anchor, offset, proof };
  }
}
