/**
 * SessionEventStream — a merged, replayable event stream for long-running
 * agent sessions. It bridges the core EventBus (AgentEventMap topics) and the
 * RunController's RunEvents into one ordered, persisted, IPC-consumable feed
 * (Electron main → renderer piping). Consumers can subscribe with `since` to
 * replay everything they missed after a reconnect — the streaming contract
 * used by the run/ IPC surface.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { EventBus as CoreBus, Envelope } from '../../core/eventbus/bus.js';
import type { RunController, RunEvent } from './run-controller.js';
import type { AgentEventName, AgentEventMap } from '../ports.js';

/** One normalized stream record (union of bus + queue events). */
export interface StreamRecord {
  /** Monotonic sequence number inside this stream (persisted across restarts). */
  readonly seq: number;
  readonly at: number;
  /** 'bus' events come from the agent EventBus; 'queue' from the RunController. */
  readonly source: 'bus' | 'queue';
  readonly topic: string;
  readonly payload: unknown;
}

export interface EventStreamOptions {
  /** Bus to bridge (agent.bus). */
  bus?: CoreBus;
  /** Agent topic pattern to mirror (default 'agent.**'). */
  pattern?: string;
  /** Persist every record as JSONL (Electron session replay). */
  filePath?: string | null;
  /** In-memory replay buffer size (default 1000). */
  bufferSize?: number;
}

export type StreamListener = (record: StreamRecord) => void;

/**
 * The stream. `attach(controller)` starts mirroring queue events; `records()`
 * and `subscribe(since)` serve reconnecting consumers. Persistence is
 * append-only JSONL; crash recovery replays the file into the buffer.
 */
export class SessionEventStream {
  private seq = 0;
  private readonly buffer: StreamRecord[] = [];
  private readonly listeners = new Set<StreamListener>();
  private readonly opts: Required<Omit<EventStreamOptions, 'bus' | 'pattern'>> & {
    bus: CoreBus | null;
    pattern: string;
  };
  private readonly unsubBus: Array<() => void> = [];
  private readonly unsubQueue: Array<() => void> = [];
  private closed = false;
  /** Serializes appends so persisted records keep their seq order. */
  private writeChain: Promise<void> = Promise.resolve();

  constructor(opts: EventStreamOptions = {}) {
    this.opts = {
      bus: opts.bus ?? null,
      pattern: opts.pattern ?? 'agent.**',
      filePath: opts.filePath ?? null,
      bufferSize: opts.bufferSize ?? 1000,
    };
    if (this.opts.bus) {
      const sub = this.opts.bus.subscribe(this.opts.pattern, (env: Envelope) => {
        this.push({
          at: env.meta.timestamp,
          source: 'bus',
          topic: env.topic,
          payload: env.payload,
        });
      });
      this.unsubBus.push(() => sub.unsubscribe());
    }
  }

  /** Start mirroring a RunController's lifecycle events. */
  attach(controller: RunController): void {
    const off = controller.subscribe((e: RunEvent) => {
      this.push({
        at: e.at,
        source: 'queue',
        topic: e.kind,
        payload: { ...(e.taskId !== undefined ? { taskId: e.taskId } : {}), ...(e.detail !== undefined ? { detail: e.detail } : {}) },
      });
    });
    this.unsubQueue.push(off);
  }

  /** Push one record (assigned the next seq, buffered, persisted, delivered). */
  private push(input: Omit<StreamRecord, 'seq'>): void {
    if (this.closed) return;
    const record: StreamRecord = { seq: ++this.seq, ...input };
    this.buffer.push(record);
    if (this.buffer.length > this.opts.bufferSize) {
      this.buffer.splice(0, this.buffer.length - this.opts.bufferSize);
    }
    for (const l of this.listeners) {
      try {
        l(record);
      } catch {
        // listener errors never break the stream
      }
    }
    void this.persist(record);
  }

  /** Replay buffer (bounded). */
  records(): readonly StreamRecord[] {
    return [...this.buffer];
  }

  /** Live subscription; `since` replays buffered records first. */
  subscribe(listener: StreamListener, options: { since?: number } = {}): () => void {
    for (const r of this.buffer) {
      if (options.since !== undefined && r.seq <= options.since) continue;
      listener(r);
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Wait for the next record matching a topic prefix (test/IPC convenience). */
  waitFor(topicPrefix: string, timeoutMs = 5000): Promise<StreamRecord> {
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => {
        off();
        reject(new Error(`waitFor('${topicPrefix}') timed out after ${timeoutMs}ms`));
      }, timeoutMs) : null;
      const off = this.subscribe((r) => {
        if (!r.topic.startsWith(topicPrefix)) return;
        if (timer) clearTimeout(timer);
        off();
        resolve(r);
      });
    });
  }

  /** JSON-serializable snapshot (Electron IPC safe). */
  snapshot(): { seq: number; size: number; records: StreamRecord[] } {
    return { seq: this.seq, size: this.buffer.length, records: [...this.buffer] };
  }

  /** Flush + close: detaches all sources and closes the file handle. */
  async close(): Promise<void> {
    this.closed = true;
    for (const off of [...this.unsubBus, ...this.unsubQueue]) off();
    this.unsubBus.length = 0;
    this.unsubQueue.length = 0;
    this.listeners.clear();
    await this.writeChain;
  }

  private persist(record: StreamRecord): Promise<void> {
    const file = this.opts.filePath;
    if (!file) return Promise.resolve();
    // Appends run one after another: two concurrent appendFile calls can
    // complete out of order, and a recovered buffer must replay in seq order.
    this.writeChain = this.writeChain.then(async () => {
      try {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.appendFile(file, JSON.stringify(record) + '\n', 'utf8');
      } catch {
        // persistence failures must not break the live stream
      }
    });
    return this.writeChain;
  }

  /** Rebuild the buffer + seq counter from a persisted JSONL file. */
  async loadPersisted(): Promise<number> {
    const file = this.opts.filePath;
    if (!file) return 0;
    let text: string;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch {
      return 0;
    }
    let loaded = 0;
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as StreamRecord;
        if (typeof rec.seq === 'number' && rec.seq > this.seq) this.seq = rec.seq;
        this.buffer.push(rec);
        loaded++;
      } catch {
        // skip corrupt lines (torn write after a crash)
      }
    }
    if (this.buffer.length > this.opts.bufferSize) {
      this.buffer.splice(0, this.buffer.length - this.opts.bufferSize);
    }
    return loaded;
  }
}

/** Type guard narrowing a stream record to a typed agent bus event. */
export function isAgentEvent<K extends AgentEventName>(
  record: StreamRecord,
  topic: K,
): record is StreamRecord & { topic: K; payload: AgentEventMap[K] } {
  return record.source === 'bus' && record.topic === topic;
}
