import { describe, expect, it } from "vitest";
import { openAndMigrate, ConnectorRepository, ConnectorSyncStateRepository } from "@co-think/storage";
import { SyncStateManager } from "@co-think/connectors";

const NOW = "2026-11-15T12:00:00.000Z";

function setup(backoff?: { baseMs: number; maxMs: number; factor: number }) {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const states = new ConnectorSyncStateRepository(db);
  return { states, manager: new SyncStateManager({ states, backoff }) };
}

describe("sync state", () => {
  it("starts clean and persists a cursor on success", () => {
    const { manager } = setup();
    const fresh = manager.state("acc-1", NOW);
    expect(fresh.cursor).toBeNull();
    expect(fresh.failureCount).toBe(0);
    const after = manager.recordSuccess({ accountId: "acc-1", now: NOW, cursor: "page-3", providerRevision: "r9" });
    expect(after.cursor).toBe("page-3");
    expect(after.providerRevision).toBe("r9");
    expect(after.lastSuccessAt).toBe(NOW);
    expect(manager.state("acc-1", NOW).cursor).toBe("page-3");
  });

  it("allows sync when no backoff is set", () => {
    const { manager } = setup();
    expect(manager.canSync("acc-1", NOW)).toEqual({ allowed: true, retryAfterMs: 0 });
  });

  it("backs off exponentially with deterministic jitter and a hard cap", () => {
    const { manager } = setup({ baseMs: 60_000, maxMs: 600_000, factor: 2 });
    const delays: number[] = [];
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const state = manager.recordFailure("acc-1", NOW, "boom");
      delays.push(Date.parse(state.backoffUntil!) - Date.parse(NOW));
    }
    // 60k, 120k, 240k, 480k (each ±20% jitter), then capped at 600k twice.
    expect(delays[0]).toBeGreaterThanOrEqual(48_000);
    expect(delays[0]).toBeLessThanOrEqual(72_000);
    expect(delays[1]).toBeGreaterThan(delays[0]);
    expect(delays[2]).toBeGreaterThan(delays[1]);
    expect(delays[3]).toBeGreaterThan(delays[2]);
    expect(delays[4]).toBe(600_000);
    expect(delays[5]).toBe(600_000);
  });

  it("jitter is deterministic for the same account and attempt", () => {
    const { manager: first } = setup({ baseMs: 60_000, maxMs: 3_600_000, factor: 2 });
    const { manager: second } = setup({ baseMs: 60_000, maxMs: 3_600_000, factor: 2 });
    const a = first.recordFailure("acc-1", NOW, "boom");
    const b = second.recordFailure("acc-1", NOW, "boom");
    expect(a.backoffUntil).toBe(b.backoffUntil);
  });

  it("different accounts get different jitter", () => {
    const { manager } = setup({ baseMs: 60_000, maxMs: 3_600_000, factor: 2 });
    const a = manager.recordFailure("acc-1", NOW, "boom");
    const b = manager.recordFailure("acc-2", NOW, "boom");
    expect(a.backoffUntil).not.toBe(b.backoffUntil);
  });

  it("blocks sync inside the window and reports the remaining time", () => {
    const { manager } = setup({ baseMs: 60_000, maxMs: 3_600_000, factor: 2 });
    manager.recordFailure("acc-1", NOW, "boom");
    const gate = manager.canSync("acc-1", NOW);
    expect(gate.allowed).toBe(false);
    expect(gate.retryAfterMs).toBeGreaterThan(0);
    const later = manager.canSync("acc-1", new Date(Date.parse(NOW) + 3_600_000).toISOString());
    expect(later.allowed).toBe(true);
  });

  it("success clears the backoff and resets the failure count", () => {
    const { manager } = setup();
    manager.recordFailure("acc-1", NOW, "boom");
    manager.recordFailure("acc-1", NOW, "boom");
    expect(manager.canSync("acc-1", NOW).allowed).toBe(false);
    manager.recordSuccess({ accountId: "acc-1", now: NOW });
    expect(manager.canSync("acc-1", NOW)).toEqual({ allowed: true, retryAfterMs: 0 });
    expect(manager.state("acc-1", NOW).failureCount).toBe(0);
  });

  it("forget removes the connection's sync memory", () => {
    const { manager } = setup();
    manager.recordSuccess({ accountId: "acc-1", now: NOW, cursor: "c-1" });
    manager.forget("acc-1");
    expect(manager.state("acc-1", NOW).cursor).toBeNull();
  });
});
