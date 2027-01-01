import { describe, expect, it } from "vitest";
import { AttentionPolicySchema, type SignalEvent } from "@co-think/contracts";
import { openAndMigrate, SignalEventRepository } from "@co-think/storage";
import { StageAFilter } from "@co-think/proactivity";

const NOW = "2026-11-15T12:00:00.000Z";

function event(overrides: Partial<SignalEvent> = {}): SignalEvent {
  return {
    id: `evt-${Math.random().toString(36).slice(2, 10)}`,
    sourceId: "watcher:/w",
    sourceEventId: `se-${Math.random().toString(36).slice(2, 10)}`,
    kind: "file-change",
    observedAt: NOW,
    occurredAt: null,
    sourceRevision: "r1",
    consentScopeId: "/w",
    sensitivity: "normal",
    payloadRef: "blob:1",
    expiresAt: null,
    deduplicationKey: `k-${Math.random().toString(36).slice(2, 10)}`,
    ...overrides,
  };
}

function setup(allowedScopes: readonly string[] = ["/w"], policyOverrides: Record<string, unknown> = {}) {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const events = new SignalEventRepository(db);
  const filter = new StageAFilter({
    events,
    policy: AttentionPolicySchema.parse(policyOverrides),
    allowedScopes: () => allowedScopes,
  });
  return { db, events, filter };
}

describe("stage A admission", () => {
  it("admits a permitted, fresh, normal-sensitivity event", () => {
    const { filter } = setup();
    const outcome = filter.admit([event()], NOW);
    expect(outcome.admitted).toHaveLength(1);
    expect(outcome.rejected).toHaveLength(0);
  });

  it("rejects events outside granted consent scopes", () => {
    const { filter } = setup(["/other"]);
    const outcome = filter.admit([event()], NOW);
    expect(outcome.admitted).toHaveLength(0);
    expect(outcome.rejected[0]?.reason).toContain("not granted");
  });

  it("rejects expired events", () => {
    const { filter } = setup();
    const outcome = filter.admit([event({ expiresAt: "2026-11-14T00:00:00.000Z" })], NOW);
    expect(outcome.admitted).toHaveLength(0);
    expect(outcome.rejected[0]?.reason).toContain("expired");
  });

  it("enforces the sensitivity ceiling", () => {
    const db = openAndMigrate({ path: ":memory:" }, NOW);
    const events = new SignalEventRepository(db);
    const filter = new StageAFilter({
      events,
      policy: AttentionPolicySchema.parse({}),
      allowedScopes: () => ["/w"],
      sensitivityCeiling: "normal",
    });
    const outcome = filter.admit([event({ sensitivity: "sensitive" })], NOW);
    expect(outcome.admitted).toHaveLength(0);
    expect(outcome.rejected[0]?.reason).toContain("above the Stage A ceiling");
  });

  it("deduplicates by key: first sighting wins, duplicates are silent", () => {
    const { filter, events } = setup();
    const same = event({ deduplicationKey: "same-key" });
    expect(filter.admit([same], NOW).admitted).toHaveLength(1);
    expect(filter.admit([event({ deduplicationKey: "same-key" })], NOW).admitted).toHaveLength(0);
    expect(events.seen("same-key")).toBe(true);
  });

  it("persists rejections too, so a rejected event is not re-judged forever", () => {
    const { filter, events } = setup(["/other"]);
    const one = event({ deduplicationKey: "r1" });
    expect(filter.admit([one], NOW).rejected).toHaveLength(1);
    expect(filter.admit([event({ deduplicationKey: "r1" })], NOW).rejected).toHaveLength(0);
    expect(events.count()).toBe(1);
  });

  it("enforces the hourly rate budget", () => {
    const { filter } = setup(["/w"], { rateBudgetPerHour: 3 });
    const batch = [event(), event(), event(), event()];
    const outcome = filter.admit(batch, NOW);
    expect(outcome.admitted).toHaveLength(3);
    expect(outcome.rejected).toHaveLength(1);
    expect(outcome.rejected[0]?.reason).toContain("rate budget");
  });

  it("the budget window rolls: an hour later there is room again", () => {
    const { filter } = setup(["/w"], { rateBudgetPerHour: 2 });
    filter.admit([event(), event()], NOW);
    const later = new Date(Date.parse(NOW) + 3_600_000 * 2).toISOString();
    const outcome = filter.admit([event({ observedAt: later })], later);
    expect(outcome.admitted).toHaveLength(1);
  });

  it("purges expired ledger rows so the dedupe store cannot grow without bound", () => {
    const { filter, events } = setup();
    filter.admit([event({ expiresAt: "2026-11-16T00:00:00.000Z" })], NOW);
    expect(events.count()).toBe(1);
    events.purgeExpired("2026-11-17T00:00:00.000Z");
    expect(events.count()).toBe(0);
  });
});
