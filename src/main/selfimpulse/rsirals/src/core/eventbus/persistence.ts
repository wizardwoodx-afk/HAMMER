/**
 * Event-bus persistence: durable JSONL event log sink/source. Bridges the
 * in-memory EventBus to disk so replays survive process restarts. The write
 * path is append-only with fsync-free buffered appends + explicit flush; the
 * read path supports streaming tail and replay reconstruction.
 */
import { createReadStream } from 'node:fs';
import { mkdir, open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { ValidationError } from '../errors/index.js';
import type { Envelope } from './bus.js';

/** Options for a JSONL event log. */
export interface EventLogOptions {
  /** Directory that holds the log file (created if missing). */
  dir: string;
  /** File name inside `dir` (default 'events.jsonl'). */
  fileName?: string;
  /** Max buffered bytes before an automatic flush (default 64 KiB). */
  flushThresholdBytes?: number;
}

/**
 * Append-only JSONL event log. Every line is one serialized Envelope.
 * Writes are ordered: callers `await append()` to guarantee ordering.
 */
export class EventLogWriter {
  private handle: FileHandle | null = null;
  private buffer = '';
  private bufferedBytes = 0;
  private appended = 0;
  private readonly filePath: string;
  private readonly flushThreshold: number;

  constructor(private readonly opts: EventLogOptions) {
    this.filePath = path.join(opts.dir, opts.fileName ?? 'events.jsonl');
    this.flushThreshold = opts.flushThresholdBytes ?? 64 * 1024;
  }

  /** Absolute path of the backing file. */
  get path(): string {
    return this.filePath;
  }

  /** Number of envelopes appended since construction. */
  get count(): number {
    return this.appended;
  }

  /** Open (and create) the backing file. Idempotent. */
  async open(): Promise<void> {
    if (this.handle) return;
    await mkdir(this.opts.dir, { recursive: true });
    this.handle = await open(this.filePath, 'a');
  }

  /** Serialize and append one envelope. Returns the byte length written (buffered). */
  async append(envelope: Envelope): Promise<number> {
    if (!this.handle) throw new ValidationError('EventLogWriter.append before open()', { topic: envelope.topic });
    const line = JSON.stringify(envelope) + '\n';
    this.buffer += line;
    this.bufferedBytes += Buffer.byteLength(line);
    this.appended++;
    if (this.bufferedBytes >= this.flushThreshold) await this.flush();
    return Buffer.byteLength(line);
  }

  /** Append many envelopes in order. */
  async appendAll(envelopes: Iterable<Envelope>): Promise<void> {
    for (const e of envelopes) await this.append(e);
  }

  /** Write buffered data to disk. */
  async flush(): Promise<void> {
    if (!this.handle || this.buffer.length === 0) return;
    const payload = this.buffer;
    this.buffer = '';
    this.bufferedBytes = 0;
    await this.handle.write(payload, null, 'utf8');
  }

  /** Flush and close. The writer is unusable afterwards. */
  async close(): Promise<void> {
    await this.flush();
    if (this.handle) {
      await this.handle.close();
      this.handle = null;
    }
  }
}

/** One parsed (or malformed) log line. */
export interface ParsedLogLine<T = unknown> {
  /** 0-based line number in the file. */
  line: number;
  ok: boolean;
  value?: T;
  raw?: string;
  error?: string;
}

/**
 * Parse a JSONL event log. Blank lines are skipped. Malformed lines are
 * reported with their line number and never abort the scan.
 */
export function parseEventLog(raw: string): ParsedLogLine[] {
  const out: ParsedLogLine[] = [];
  const lines = raw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i]!.trim();
    if (s.length === 0) continue;
    try {
      out.push({ line: i, ok: true, value: JSON.parse(s) });
    } catch (e) {
      out.push({ line: i, ok: false, raw: s, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

/**
 * Read a range of envelopes from a JSONL event log, streaming to bound
 * memory. `offset` is the 0-based envelope index (not byte offset);
 * `limit` caps the count.
 */
export async function readEventLog(
  filePath: string,
  opts: { offset?: number; limit?: number; signal?: AbortSignal } = {},
): Promise<{ envelopes: Envelope[]; malformed: number; scanned: number }> {
  const offset = opts.offset ?? 0;
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  const envelopes: Envelope[] = [];
  let malformed = 0;
  let scanned = 0;
  const stream = createReadStream(filePath, { encoding: 'utf8' });
  const iterator = stream[Symbol.asyncIterator]();
  let pending = '';
  try {
    for (;;) {
      if (opts.signal?.aborted) throw opts.signal.reason ?? new DOMException('Aborted', 'AbortError');
      const chunk = await iterator.next();
      if (chunk.done) break;
      pending += chunk.value as string;
      let nl: number;
      while ((nl = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, nl).trim();
        pending = pending.slice(nl + 1);
        if (line.length === 0) continue;
        scanned++;
        if (scanned <= offset) continue;
        try {
          envelopes.push(JSON.parse(line) as Envelope);
        } catch {
          malformed++;
        }
        if (envelopes.length >= limit) {
          stream.destroy();
          return { envelopes, malformed, scanned };
        }
      }
    }
  } finally {
    stream.destroy();
  }
  return { envelopes, malformed, scanned };
}

/** Tail a log file: resolve when `count` envelopes have been read or EOF. */
export async function tailEventLog(
  filePath: string,
  count: number,
  signal?: AbortSignal,
): Promise<Envelope[]> {
  const stats = await readEventLog(filePath, { limit: count, signal });
  return stats.envelopes;
}

/**
 * Replay every valid envelope from a log file through `emit` (typically
 * `bus.replay` or `bus.publish`). Malformed lines increment the returned
 * counter and are logged via `onMalformed`.
 */
export async function replayEventLog(
  filePath: string,
  emit: (envelope: Envelope) => void,
  onMalformed?: (line: number, error: string) => void,
  signal?: AbortSignal,
): Promise<{ replayed: number; malformed: number }> {
  const { envelopes, malformed } = await readEventLog(filePath, { signal });
  for (const e of envelopes) emit(e);
  if (onMalformed && malformed > 0) onMalformed(-1, `${malformed} malformed line(s) skipped`);
  return { replayed: envelopes.length, malformed };
}
