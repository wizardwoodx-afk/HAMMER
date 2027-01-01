/**
 * JSONL persistence for variant archive records (conventions: every Store has
 * a JSONL/file-backed implementation). Records are append-only: once written,
 * a VariantRecord is never mutated — status transitions append successor
 * records keyed by (variantId, revision).
 */
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { safeStringify } from '../../core/utils/json.js';
import { createReadStream } from 'node:fs';
import readline from 'node:readline';
import type { VariantRecord } from '../schemas.js';

/** A durable record: the immutable payload plus its revision counter. */
export interface ArchiveRecordLine {
  revision: number;
  record: VariantRecord;
}

/** Low-level archive persistence: append + replay from JSONL. */
export class ArchiveStore {
  private readonly dir: string;
  private readonly logPath: string;
  /** Latest revision per variant id. */
  private latest = new Map<string, ArchiveRecordLine>();
  /** Full revision history (variantId -> ordered revisions). */
  private history = new Map<string, ArchiveRecordLine[]>();
  private opened = false;

  constructor(dir: string) {
    this.dir = dir;
    this.logPath = join(dir, 'archive-log.jsonl');
  }

  /** Replay the JSONL log into memory (crash-tolerant: torn tail ignored). */
  async open(): Promise<void> {
    if (this.opened) return;
    await mkdir(this.dir, { recursive: true });
    try {
      const rl = readline.createInterface({
        input: createReadStream(this.logPath, { encoding: 'utf8' }),
        crlfDelay: Infinity,
      });
      for await (const line of rl) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        try {
          const parsed = JSON.parse(trimmed) as ArchiveRecordLine;
          this.apply(parsed);
        } catch {
          break; // torn tail write from a crash — stop replay
        }
      }
    } catch {
      // no log yet — fresh store
    }
    this.opened = true;
  }

  private apply(line: ArchiveRecordLine): void {
    const existing = this.history.get(line.record.id) ?? [];
    existing.push(line);
    this.history.set(line.record.id, existing);
    const cur = this.latest.get(line.record.id);
    if (!cur || line.revision > cur.revision) this.latest.set(line.record.id, line);
  }

  /** Append a record; assigns the next revision for that variant id. */
  async append(record: VariantRecord): Promise<ArchiveRecordLine> {
    if (!this.opened) await this.open();
    const prev = this.latest.get(record.id);
    const line: ArchiveRecordLine = { revision: prev ? prev.revision + 1 : 0, record };
    await this.rawAppend(line);
    this.apply(line);
    return line;
  }

  private rawAppend(line: ArchiveRecordLine): Promise<void> {
    return appendFile(this.logPath, safeStringify(line) + '\n', 'utf8');
  }

  /** Latest revision of a variant (or null). */
  get(id: string): ArchiveRecordLine | null {
    return this.latest.get(id) ?? null;
  }

  /** All revisions of a variant, oldest first. */
  revisionsOf(id: string): ArchiveRecordLine[] {
    return [...(this.history.get(id) ?? [])].sort((a, b) => a.revision - b.revision);
  }

  /** All latest-revision records, insertion order. */
  all(): ArchiveRecordLine[] {
    return [...this.latest.values()];
  }

  get size(): number {
    return this.latest.size;
  }
}
