/**
 * Event envelopes and file-watcher coalescing (blueprint §11.1).
 *
 * Every permitted source normalizes into the same typed envelope with
 * provenance and a consent-scope reference. File watchers are noisy and
 * incomplete: raw watcher events are coalesced inside a window and verified
 * through an injected stat/hash check before they are treated as changes at
 * all — and no model call happens per filesystem event, only per admitted
 * batch downstream.
 */

import { SignalEventSchema, workspaceId, type SignalEvent } from "@co-think/contracts";
import type { EventKind } from "@co-think/contracts";

export interface EnvelopeInput {
  readonly sourceId: string;
  readonly sourceEventId: string;
  readonly kind: EventKind;
  readonly observedAt: string;
  readonly occurredAt?: string | null;
  readonly sourceRevision?: string | null;
  readonly consentScopeId: string;
  readonly sensitivity?: SignalEvent["sensitivity"];
  /** Reference to the payload; the payload itself never rides in the envelope. */
  readonly payloadRef: string;
  readonly expiresAt?: string | null;
  readonly deduplicationKey?: string;
}

/** Kinds a source is allowed to emit; anything else is a normalization error. */
const SOURCE_KINDS: Readonly<Record<string, EventKind>> = {
  command: "explicit-command",
  "explicit-command": "explicit-command",
  schedule: "schedule",
  "schedule-wake": "schedule",
  calendar: "calendar-change",
  "calendar-change": "calendar-change",
  file: "file-change",
  "file-change": "file-change",
  task: "task-status",
  "task-status": "task-status",
  resume: "app-resume",
  "app-resume": "app-resume",
  focus: "focus-state",
  "focus-state": "focus-state",
  commitment: "commitment-due",
  "commitment-due": "commitment-due",
  deadline: "deadline-approaching",
  "deadline-approaching": "deadline-approaching",
  stale: "goal-stale",
  "goal-stale": "goal-stale",
};

export interface EnvelopeResult {
  readonly event: SignalEvent | null;
  readonly reason: string | null;
}

export function toSignalEvent(input: EnvelopeInput): EnvelopeResult {
  const kind = SOURCE_KINDS[input.kind] ?? (input.kind as EventKind);
  if (!SOURCE_KINDS[input.kind] && !Object.values(SOURCE_KINDS).includes(kind)) {
    return { event: null, reason: `unknown event kind: ${input.kind}` };
  }
  if (input.sourceId.trim().length === 0) {
    return { event: null, reason: "an event needs a source id" };
  }
  if (input.consentScopeId.trim().length === 0) {
    return { event: null, reason: "an event needs a consent-scope reference" };
  }
  const observed = Date.parse(input.observedAt);
  if (!Number.isFinite(observed)) {
    return { event: null, reason: "observedAt is not a valid date" };
  }
  if (input.occurredAt !== undefined && input.occurredAt !== null && !Number.isFinite(Date.parse(input.occurredAt))) {
    return { event: null, reason: "occurredAt is not a valid date" };
  }
  if (input.payloadRef.trim().length === 0) {
    return { event: null, reason: "an event needs a payload reference" };
  }
  const deduplicationKey =
    input.deduplicationKey ?? `${input.sourceId.trim()}:${kind}:${input.sourceEventId.trim() || workspaceId("srcevt")}`;
  const event = SignalEventSchema.parse({
    id: workspaceId("evt"),
    sourceId: input.sourceId.trim(),
    sourceEventId: input.sourceEventId.trim() || workspaceId("srcevt"),
    kind,
    observedAt: new Date(observed).toISOString(),
    occurredAt: input.occurredAt ?? null,
    sourceRevision: input.sourceRevision ?? null,
    consentScopeId: input.consentScopeId.trim(),
    sensitivity: input.sensitivity ?? "normal",
    payloadRef: input.payloadRef.trim(),
    expiresAt: input.expiresAt ?? null,
    deduplicationKey: deduplicationKey.slice(0, 500),
  });
  return { event, reason: null };
}

/* ------------------------------------------------------------------ *
 * File-watcher coalescing
 * ------------------------------------------------------------------ */

export interface RawWatcherEvent {
  readonly path: string;
  readonly kind: string;
  readonly at: string;
}

/**
 * The verification hook: the coalescer never trusts a watcher event by
 * itself. A real implementation stats and hashes the file; tests inject a
 * stub. Returning null means the file is gone or unreadable and the event
 * dies here.
 */
export interface WatcherVerifier {
  verify(path: string): { revision: string; exists: true } | { exists: false };
}

export interface CoalescerOptions {
  /** How long to hold events before flushing, in milliseconds. */
  readonly windowMs: number;
  readonly verifier: WatcherVerifier;
}

export interface CoalescedChange {
  readonly path: string;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly eventCount: number;
  readonly revision: string;
}

export interface CoalesceFlush {
  readonly changes: readonly CoalescedChange[];
  readonly droppedUnverified: number;
}

/**
 * Batches raw watcher events per path inside a time window, then verifies
 * each distinct path exactly once at flush time. Ten events for one file
 * become one verified change with one revision — the noise the blueprint
 * warns about never reaches Stage A.
 */
export class FileWatcherCoalescer {
  private readonly windowMs: number;
  private readonly verifier: WatcherVerifier;
  private readonly pending = new Map<
    string,
    { firstSeenAt: string; lastSeenAt: string; eventCount: number; openedAt: number }
  >();

  constructor(options: CoalescerOptions) {
    this.windowMs = options.windowMs;
    this.verifier = options.verifier;
  }

  add(event: RawWatcherEvent, nowMs: number): void {
    const existing = this.pending.get(event.path);
    if (existing === undefined) {
      this.pending.set(event.path, {
        firstSeenAt: event.at,
        lastSeenAt: event.at,
        eventCount: 1,
        openedAt: nowMs,
      });
      return;
    }
    existing.lastSeenAt = event.at;
    existing.eventCount += 1;
  }

  /**
   * Flush paths whose window has elapsed. Verification happens here, once
   * per path: a file that no longer exists or fails the check is dropped,
   * and the count of dropped events is reported so the surface can show it.
   */
  flush(nowMs: number, now: string): CoalesceFlush {
    const changes: CoalescedChange[] = [];
    let droppedUnverified = 0;
    for (const [path, entry] of [...this.pending.entries()]) {
      if (nowMs - entry.openedAt < this.windowMs) {
        continue;
      }
      this.pending.delete(path);
      const verified = this.verifier.verify(path);
      if (!verified.exists) {
        droppedUnverified += entry.eventCount;
        continue;
      }
      changes.push({
        path,
        firstSeenAt: entry.firstSeenAt,
        lastSeenAt: entry.lastSeenAt,
        eventCount: entry.eventCount,
        revision: verified.revision,
      });
    }
    void now;
    return { changes, droppedUnverified };
  }

  pendingCount(): number {
    return this.pending.size;
  }
}
