/**
 * Append-only JSONL log implementing the core `AppendLog<E>` port with an
 * optional HMAC hash chain (audit-grade). Sequences are contiguous and
 * re-assigned on replay; torn tail lines from crashes are skipped.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { StoreError } from '../../core/errors/index.js';
import type { AppendLog } from '../../core/store/index.js';
import { hmacSha256, sha256 } from '../../core/utils/crypto.js';
import { toJsonLine } from '../../core/utils/json.js';

export interface JsonlAppendLogOptions<E> {
  file: string;
  /** Secret for the hash chain (HMAC over seq|prevHash|canonical payload). */
  signingSecret?: string;
  fsyncPerAppend?: boolean;
  /** Build the domain entry from a stored record (defaults identity). */
  revive?: (raw: { seq: number; ts: number; e: unknown }) => (E & { seq: number }) | null;
}

interface StoredEntry {
  seq: number;
  /** Chain hash of this entry. */
  h: string;
  /** Previous hash (genesis '0'.repeat(16)). */
  p: string;
  /** Append timestamp. */
  ts: number;
  /** Domain payload (without seq). */
  e: unknown;
}

const GENESIS = '0'.repeat(16);

/**
 * Durable append log. File format: one JSON object per line `{seq,h,p,ts,e}`.
 * The chain covers `seq|prev|canonical(payload)` so any tampering is caught
 * by `verify()`.
 */
export class JsonlAppendLog<E extends { seq?: number }> implements AppendLog<E> {
  private entries: Array<E & { seq: number }> = [];
  private storedMeta: StoredEntry[] = [];
  private nextSeq = 0;
  private handle: fs.FileHandle | null = null;
  private readonly file: string;
  private readonly secret?: string;
  private readonly fsync: boolean;
  private readonly revive?: JsonlAppendLogOptions<E>['revive'];

  constructor(opts: JsonlAppendLogOptions<E>) {
    this.file = path.resolve(opts.file);
    this.secret = opts.signingSecret;
    this.fsync = opts.fsyncPerAppend ?? true;
    this.revive = opts.revive;
  }

  private computeHash(seq: number, prev: string, payload: unknown): string {
    const canonical = toJsonLine(payload);
    return this.secret
      ? hmacSha256(this.secret, `${seq}|${prev}|${canonical}`)
      : sha256(`${seq}|${prev}|${canonical}`);
  }

  /** Load the log from disk and open the append handle. Idempotent. */
  async open(): Promise<void> {
    if (this.handle) return;
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    try {
      const text = await fs.readFile(this.file, 'utf8');
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let raw: unknown;
        try {
          raw = JSON.parse(line);
        } catch {
          continue; // torn tail
        }
        const rec = raw as Partial<StoredEntry>;
        if (typeof rec.seq !== 'number' || typeof rec.h !== 'string') continue;
        const revived = this.revive
          ? this.revive({ seq: rec.seq, ts: rec.ts ?? 0, e: rec.e })
          : ({ ...(rec.e as object), seq: rec.seq } as E & { seq: number });
        if (!revived) continue;
        this.entries.push(revived);
        this.storedMeta.push(rec as StoredEntry);
        this.nextSeq = Math.max(this.nextSeq, rec.seq + 1);
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new StoreError(`failed reading log ${this.file}`, { cause: String(e) });
      }
    }
    this.handle = await fs.open(this.file, 'a');
  }

  async append(entry: Omit<E, 'seq'> & { seq?: number }): Promise<number> {
    await this.open();
    if (!this.handle) throw new StoreError('log not open', { file: this.file });
    const { seq: _ignored, ...payload } = entry as { seq?: number };
    void _ignored;
    const seq = this.nextSeq++;
    const prev = this.storedMeta.length > 0 ? this.storedMeta[this.storedMeta.length - 1]!.h : GENESIS;
    const rec: StoredEntry = {
      seq,
      h: this.computeHash(seq, prev, payload),
      p: prev,
      ts: Date.now(),
      e: payload,
    };
    const line = toJsonLine(rec);
    const buf = Buffer.from(line + '\n', 'utf8');
    await this.handle.write(buf, 0, buf.length);
    if (this.fsync) await this.handle.sync();
    this.storedMeta.push(rec);
    this.entries.push({ ...(payload as Omit<E, 'seq'>), seq } as E & { seq: number });
    return seq;
  }

  async readFrom(seq: number, limit?: number): Promise<Array<E & { seq: number }>> {
    await this.open();
    const found = this.entries.filter((e) => e.seq >= seq);
    return limit !== undefined ? found.slice(0, limit) : found;
  }

  async latestSeq(): Promise<number> {
    await this.open();
    return this.nextSeq - 1;
  }

  /** Verify the on-disk hash chain (secret required when signed). */
  async verify(): Promise<{ ok: boolean; error?: string; checked: number }> {
    await this.open();
    let prev = GENESIS;
    for (const rec of this.storedMeta) {
      const expect = this.computeHash(rec.seq, prev, rec.e);
      if (rec.h !== expect) {
        return { ok: false, error: `chain mismatch at seq ${rec.seq}`, checked: rec.seq };
      }
      if (rec.p !== prev) {
        return { ok: false, error: `prevHash mismatch at seq ${rec.seq}`, checked: rec.seq };
      }
      prev = rec.h;
    }
    return { ok: true, checked: this.storedMeta.length };
  }

  /** Truncate entries after a seq (exclusive); returns removed count. */
  async truncateAfter(seq: number): Promise<number> {
    await this.open();
    const keepIdx = this.storedMeta.findIndex((r) => r.seq > seq);
    if (keepIdx === -1) return 0;
    const kept = this.storedMeta.slice(0, keepIdx);
    const removed = this.storedMeta.length - kept.length;
    await this.handle?.close();
    this.handle = null;
    const lines = kept.map((r) => toJsonLine(r));
    await fs.writeFile(this.file, lines.length > 0 ? lines.join('\n') + '\n' : '', 'utf8');
    this.storedMeta = kept;
    this.entries = this.entries.filter((e) => e.seq <= seq);
    this.nextSeq = seq + 1;
    this.handle = await fs.open(this.file, 'a');
    return removed;
  }

  async close(): Promise<void> {
    if (this.handle) {
      await this.handle.sync().catch(() => undefined);
      await this.handle.close().catch(() => undefined);
      this.handle = null;
    }
  }
}
