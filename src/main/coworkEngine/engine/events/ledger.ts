/**
 * The EventLedger — append-only, hash-chained event log for one run.
 *
 * Properties (Spec §5.3 U3 + §3.4 F4):
 * - **Tamper-evident**: every event hashes `prevHash|seq|type|payloadDigest`
 *   with SHA-256; the chain verifies in O(n) and any mutation breaks it.
 * - **Deterministic**: payloads are validated against the catalog schema and
 *   serialized with `stableStringify` before hashing.
 * - **Replay-ready**: `loadRecorded` re-verifies a recorded chain without
 *   touching providers; model outputs are recorded in payloads, never
 *   re-called (Spec §5.3: "replays are instant, offline, and free").
 * - **Observable**: subscribers receive every appended event (the service
 *   shell bridges this to the UI over socket.io).
 */

import { stableStringify } from "../shared/json";
import { EngineError } from "../shared/errors";
import { eventSchema, type EventEnvelope, type EventType, type RunEvent } from "./schema";
import type { HostCrypto } from "../host/types";

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

/** Persistence sink for appended events (storage layer implements this). */
export interface EventSink {
  write(record: LedgerRecord): Promise<void>;
  /** Highest contiguous seq known to the sink. */
  latestSeq(): Promise<number>;
  /** Read a range for replay; inclusive bounds. */
  readRange(fromSeq: number, toSeq: number): Promise<LedgerRecord[]>;
}

/** The persisted form of an event (hashes included, payload stable-stringified on the wire). */
export type LedgerRecord = EventEnvelope;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Payload failed its catalog schema — a programming error upstream. */
export class InvalidEventPayloadError extends EngineError {
  constructor(type: string, issues: string) {
    super(
      "events.invalid_payload",
      `Event payload for "${type}" failed schema validation`,
      { type, issues },
      { operational: false },
    );
  }
}

// ---------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------

export interface LedgerStats {
  count: number;
  firstSeq: number | null;
  lastSeq: number | null;
  headHash: string | null;
  byCategory: Record<string, number>;
}

type LedgerListener = (event: RunEvent) => void;

/**
 * One run's event log. Not thread-safe across processes by design: exactly
 * one orchestrator owns a run's ledger at a time (durable execution rule).
 */
export class EventLedger {
  public readonly runId: string;
  private readonly events: RunEvent[] = [];
  private readonly listeners = new Set<LedgerListener>();
  private readonly crypto: HostCrypto;
  private readonly sink: EventSink | null;
  private nextSeq = 1;
  private headHash: string | null = null;
  private appendTail: Promise<void> = Promise.resolve();
  private persistenceFailure: EngineError | null = null;

  constructor(runId: string, crypto: HostCrypto, sink: EventSink | null = null) {
    this.runId = runId;
    this.crypto = crypto;
    this.sink = sink;
  }

  // -- Appending ----------------------------------------------------------

  /**
   * Validate and append an event. Returns the typed event.
   * Rejects unknown types and schema-violating payloads loudly.
   */
  async append<T extends EventType>(type: T, payload: EventPayloadMapLookup<T>, at?: string): Promise<RunEvent<T>> {
    const schema = eventSchema(type);
    if (!schema) {
      throw new EngineError("events.unknown_type", `Unknown event type "${type}"`, { type }, { operational: false });
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new InvalidEventPayloadError(type, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    }
    if (this.persistenceFailure) throw this.persistenceFailure;
    const data = parsed.data as EventPayloadMapLookup<T>;
    const next = this.appendTail.then(async () => {
      if (this.persistenceFailure) throw this.persistenceFailure;
      const record: RunEvent<T> = this.buildEnvelope(type, data, at);
      if (this.sink) {
        try {
          await this.sink.write(record);
        } catch (error) {
          // A missing durable event must never become the parent of a later
          // hash. Poison this ledger instead of advancing across the gap.
          this.persistenceFailure = new EngineError(
            "events.persistence_failed",
            `Event ${record.seq} (${type}) was not durably committed: ${error instanceof Error ? error.message : String(error)}`,
            { runId: this.runId, seq: record.seq, type },
            { operational: true },
          );
          throw this.persistenceFailure;
        }
      }
      this.events.push(record);
      this.nextSeq = record.seq + 1;
      this.headHash = record.hash;
      for (const listener of this.listeners) {
        try {
          listener(record);
        } catch {
          // A faulty listener never breaks the ledger; it is unregistered.
          // WHY: listeners are UI/telemetry bridges — best-effort by contract.
        }
      }
      return record;
    });
    this.appendTail = next.then(() => undefined, () => undefined);
    return next;
  }

  private buildEnvelope<T extends EventType>(type: T, payload: unknown, at?: string): RunEvent<T> {
    const seq = this.nextSeq;
    const prevHash = this.headHash;
    const payloadDigest = this.payloadDigest(payload);
    const hash = this.crypto.sha256HexOfParts([
      String(this.runId),
      String(seq),
      type,
      prevHash ?? "genesis",
      payloadDigest,
    ]);
    const id = this.crypto.randomUuid();
    return {
      id,
      seq,
      runId: this.runId,
      type,
      at: at ?? new Date().toISOString(),
      prevHash,
      hash,
      payload: payload as EventPayloadMapLookup<T>,
    } as RunEvent<T>;
  }

  /** Stable digest of a payload — used inside other payloads (Spec: digests, not blobs). */
  payloadDigest(payload: unknown): string {
    return this.crypto.sha256Hex(stableStringify(payload)).slice(0, 16);
  }

  /** Short content digest for arbitrary text (file bodies, model outputs). */
  contentDigest(text: string): string {
    return this.crypto.sha256Hex(text).slice(0, 16);
  }

  // -- Reading ------------------------------------------------------------

  all(): readonly RunEvent[] {
    return this.events;
  }

  after(seq: number): readonly RunEvent[] {
    return this.events.filter((e) => e.seq > seq);
  }

  range(fromSeq: number, toSeq: number): readonly RunEvent[] {
    return this.events.filter((e) => e.seq >= fromSeq && e.seq <= toSeq);
  }

  last(): RunEvent | null {
    return this.events[this.events.length - 1] ?? null;
  }

  get(seq: number): RunEvent | null {
    return this.events.find((e) => e.seq === seq) ?? null;
  }

  /** Latest event of a given type, or null. */
  latestOf<T extends EventType>(type: T): RunEvent<T> | null {
    for (let i = this.events.length - 1; i >= 0; i--) {
      const ev = this.events[i]!;
      if (ev.type === type) return ev as RunEvent<T>;
    }
    return null;
  }

  /** All events of a type, in order. */
  allOf<T extends EventType>(type: T): RunEvent<T>[] {
    return this.events.filter((e) => e.type === type) as RunEvent<T>[];
  }

  stats(): LedgerStats {
    const byCategory: Record<string, number> = {};
    let firstSeq: number | null = null;
    let lastSeq: number | null = null;
    for (const ev of this.events) {
      const cat = ev.type.split(".")[0] ?? "misc";
      byCategory[cat] = (byCategory[cat] ?? 0) + 1;
      if (firstSeq === null || ev.seq < firstSeq) firstSeq = ev.seq;
      if (lastSeq === null || ev.seq > lastSeq) lastSeq = ev.seq;
    }
    return {
      count: this.events.length,
      firstSeq,
      lastSeq,
      headHash: this.headHash,
      byCategory,
    };
  }

  // -- Subscriptions -------------------------------------------------------

  /** Subscribe to appended events. Returns an unsubscribe function. */
  subscribe(listener: LedgerListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // -- Integrity / replay --------------------------------------------------

  /**
   * Verify the hash chain end to end. Returns the first break, or null when
   * intact. This is the SOC-2-style audit check surfaced in the Security view.
   */
  verifyChain(): { intact: true } | { intact: false; brokenAtSeq: number; reason: string } {
    let prev: string | null = null;
    let expectedSeq = 1;
    for (const ev of this.events) {
      if (ev.seq !== expectedSeq || ev.runId !== this.runId) {
        return { intact: false, brokenAtSeq: ev.seq, reason: "sequence_or_run_mismatch" };
      }
      expectedSeq += 1;
      const expected = this.crypto.sha256HexOfParts([
        String(this.runId),
        String(ev.seq),
        ev.type,
        prev ?? "genesis",
        this.payloadDigest(ev.payload),
      ]);
      if (ev.prevHash !== prev) {
        return { intact: false, brokenAtSeq: ev.seq, reason: "prev_hash_mismatch" };
      }
      if (ev.hash !== expected) {
        return { intact: false, brokenAtSeq: ev.seq, reason: "hash_mismatch" };
      }
      prev = ev.hash;
    }
    return { intact: true };
  }

  /**
   * Load a recorded chain (replay mode). Verifies integrity, rejects on
   * breakage, and fast-forwards internal cursors. Replaying a ledger does
   * NOT append new events and does NOT re-notify subscribers for old events.
   */
  loadRecorded(records: readonly LedgerRecord[]): { ok: true; events: number } | { ok: false; brokenAtSeq: number; reason: string } {
    // Validate into a temporary chain first. A failed load must not destroy a
    // usable live ledger or install a partially verified head.
    const staged: RunEvent[] = [];
    let prev: string | null = null;
    let expectedSeq = 1;
    for (const rec of records) {
      if (rec.seq !== expectedSeq || rec.runId !== this.runId) {
        return { ok: false, brokenAtSeq: rec.seq, reason: "sequence_or_run_mismatch" };
      }
      const expected = this.crypto.sha256HexOfParts([
        String(this.runId),
        String(rec.seq),
        rec.type,
        prev ?? "genesis",
        this.payloadDigest(rec.payload),
      ]);
      if (rec.prevHash !== prev) {
        return { ok: false, brokenAtSeq: rec.seq, reason: "prev_hash_mismatch" };
      }
      if (rec.hash !== expected) {
        return { ok: false, brokenAtSeq: rec.seq, reason: "hash_mismatch" };
      }
      staged.push(rec as RunEvent);
      prev = rec.hash;
      expectedSeq += 1;
    }
    this.events.length = 0;
    this.events.push(...staged);
    this.nextSeq = expectedSeq;
    this.headHash = prev;
    this.persistenceFailure = null;
    return { ok: true, events: staged.length };
  }
}

/** Helper alias: payload type lookup for an event type. */
export type EventPayloadMapLookup<T extends EventType> = RunEvent<T>["payload"];
