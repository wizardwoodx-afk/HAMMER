import { describe, expect, it } from "vitest";
import { FileWatcherCoalescer, toSignalEvent, type WatcherVerifier } from "@co-think/proactivity";

describe("event envelopes", () => {
  it("normalizes a permitted event into the full §11.1 shape", () => {
    const result = toSignalEvent({
      sourceId: "watcher:/w",
      sourceEventId: "evt-1",
      kind: "file",
      observedAt: "2026-11-15T12:00:00.000Z",
      consentScopeId: "/w",
      payloadRef: "blob:abc123",
      sourceRevision: "r7",
      sensitivity: "personal",
    });
    expect(result.event).not.toBeNull();
    expect(result.event).toMatchObject({
      sourceId: "watcher:/w",
      kind: "file-change",
      consentScopeId: "/w",
      sensitivity: "personal",
      sourceRevision: "r7",
      payloadRef: "blob:abc123",
    });
    expect(result.event?.deduplicationKey).toBe("watcher:/w:file-change:evt-1");
    expect(result.event?.occurredAt).toBeNull();
  });

  it("rejects events without consent scope, source, payload, or a valid time", () => {
    const base = {
      sourceId: "s",
      sourceEventId: "e",
      kind: "file" as const,
      observedAt: "2026-11-15T12:00:00.000Z",
      consentScopeId: "/w",
      payloadRef: "blob:1",
    };
    expect(toSignalEvent({ ...base, consentScopeId: "" }).reason).toContain("consent-scope");
    expect(toSignalEvent({ ...base, sourceId: "" }).reason).toContain("source id");
    expect(toSignalEvent({ ...base, payloadRef: "" }).reason).toContain("payload reference");
    expect(toSignalEvent({ ...base, observedAt: "nope" }).reason).toContain("not a valid date");
    expect(toSignalEvent({ ...base, kind: "screen-capture" as never }).reason).toContain("unknown event kind");
  });

  it("derives a stable deduplication key when none is given", () => {
    const first = toSignalEvent({
      sourceId: "cal",
      sourceEventId: "x1",
      kind: "calendar",
      observedAt: "2026-11-15T12:00:00.000Z",
      consentScopeId: "calendar.read",
      payloadRef: "blob:2",
    });
    const second = toSignalEvent({
      sourceId: "cal",
      sourceEventId: "x1",
      kind: "calendar-change",
      observedAt: "2026-11-15T13:00:00.000Z",
      consentScopeId: "calendar.read",
      payloadRef: "blob:3",
    });
    expect(first.event?.deduplicationKey).toBe(second.event?.deduplicationKey);
  });
});

describe("file-watcher coalescing", () => {
  function verifier(results: Record<string, { revision: string } | null>): WatcherVerifier {
    return {
      verify(path: string) {
        const entry = results[path];
        return entry === undefined || entry === null ? { exists: false } : { exists: true, revision: entry.revision };
      },
    };
  }

  it("coalesces many events for one path into one verified change", () => {
    const coalescer = new FileWatcherCoalescer({ windowMs: 1_000, verifier: verifier({ "/w/a.md": { revision: "r2" } }) });
    for (let index = 0; index < 10; index += 1) {
      coalescer.add({ path: "/w/a.md", kind: "modify", at: "2026-11-15T12:00:00.000Z" }, 0);
    }
    expect(coalescer.pendingCount()).toBe(1);
    const flush = coalescer.flush(2_000, "2026-11-15T12:00:02.000Z");
    expect(flush.changes).toHaveLength(1);
    expect(flush.changes[0]?.eventCount).toBe(10);
    expect(flush.changes[0]?.revision).toBe("r2");
    expect(flush.droppedUnverified).toBe(0);
  });

  it("holds events inside the window and flushes only elapsed ones", () => {
    const coalescer = new FileWatcherCoalescer({ windowMs: 5_000, verifier: verifier({ "/w/a.md": { revision: "r1" } }) });
    coalescer.add({ path: "/w/a.md", kind: "modify", at: "2026-11-15T12:00:00.000Z" }, 0);
    expect(coalescer.flush(3_000, "2026-11-15T12:00:03.000Z").changes).toHaveLength(0);
    expect(coalescer.flush(6_000, "2026-11-15T12:00:06.000Z").changes).toHaveLength(1);
  });

  it("drops unverified paths and reports how many events died", () => {
    const coalescer = new FileWatcherCoalescer({ windowMs: 1_000, verifier: verifier({}) });
    coalescer.add({ path: "/w/deleted.md", kind: "modify", at: "2026-11-15T12:00:00.000Z" }, 0);
    coalescer.add({ path: "/w/deleted.md", kind: "modify", at: "2026-11-15T12:00:00.500Z" }, 100);
    const flush = coalescer.flush(2_000, "2026-11-15T12:00:02.000Z");
    expect(flush.changes).toHaveLength(0);
    expect(flush.droppedUnverified).toBe(2);
  });

  it("tracks distinct paths independently", () => {
    const coalescer = new FileWatcherCoalescer({
      windowMs: 1_000,
      verifier: verifier({ "/w/a.md": { revision: "r1" }, "/w/b.md": { revision: "r9" } }),
    });
    coalescer.add({ path: "/w/a.md", kind: "modify", at: "2026-11-15T12:00:00.000Z" }, 0);
    coalescer.add({ path: "/w/b.md", kind: "create", at: "2026-11-15T12:00:00.200Z" }, 200);
    const flush = coalescer.flush(2_000, "2026-11-15T12:00:02.000Z");
    expect(flush.changes.map((change) => change.path).sort()).toEqual(["/w/a.md", "/w/b.md"]);
  });
});
