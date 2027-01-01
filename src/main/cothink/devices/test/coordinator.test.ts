import { describe, expect, it } from "vitest";
import { DeviceCoordinator, JournalKind, nextJournalEntry, verifyJournal, type WorkUnit } from "@co-think/devices";

const NOW = 1_000_000;
const MINUTE = 60_000;

function unit(id: string): WorkUnit {
  return {
    id,
    title: "Index records",
    detail: "local store",
    requires: { compute: 0, storage: 0, screen: 0, input: 0, network: 0, trusted: 3 },
    localityHint: "",
    spoonCost: 1,
    leaseMinutes: 10,
    tags: [],
  };
}

function coordinatorWithServer(journalLimit = 5_000, initialJournal: ReturnType<typeof nextJournalEntry>[] = []): DeviceCoordinator {
  const coordinator = new DeviceCoordinator({ journalLimit, initialJournal });
  expect(coordinator.checkin("home-server", NOW)).toBe(true);
  return coordinator;
}

describe("checkin and machine registry", () => {
  it("tracks presence and clamps load", () => {
    const coordinator = new DeviceCoordinator();
    expect(coordinator.checkin("home-server", NOW, 0.25)).toBe(true);
    expect(coordinator.checkin("unknown", NOW)).toBe(false);
    expect(coordinator.machinesList().find((m) => m.id === "home-server")?.load).toBe(0.25);
    expect(coordinator.checkin("home-server", NOW + 1, 4)).toBe(true);
    expect(coordinator.machinesList().find((m) => m.id === "home-server")?.load).toBe(1);
  });

  it("adds a host-supplied machine", () => {
    const coordinator = new DeviceCoordinator();
    const before = coordinator.machinesList().length;
    coordinator.upsertMachine(
      {
        id: "desk-2",
        name: "Desk Two",
        deviceClass: "desktop",
        trusted: 2,
        capabilities: { compute: 2, storage: 2, screen: 2, input: 2, network: 2, trusted: 2 },
        costProfile: 1,
        latencyClass: 1,
        availability: [],
        syncCadenceMin: 30,
        forbiddenDefaults: [],
        description: "a second machine",
      },
      NOW,
    );
    expect(coordinator.machinesList().length).toBe(before + 1);
    expect(coordinator.checkin("desk-2", NOW)).toBe(true);
  });
});

describe("atomic distribution", () => {
  it("commits leases and journal entries together with a valid chain", () => {
    const coordinator = coordinatorWithServer();
    const result = coordinator.distribute([unit("u1"), unit("u2")], NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.newLeases).toHaveLength(2);
    expect(result.value.newLeases.every((lease) => lease.holder === "home-server")).toBe(true);
    expect(coordinator.activeLeases()).toHaveLength(2);
    expect(coordinator.journalEntries()).toHaveLength(2);
    expect(coordinator.journalEntries().every((entry) => entry.kind === JournalKind.Assigned)).toBe(true);
    expect(verifyJournal(coordinator.journalEntries())).toBeNull();
  });
});

describe("broken chain", () => {
  it("refuses to route when the restored journal is torn", () => {
    const valid = nextJournalEntry(null, "home-server", "u1", JournalKind.Assigned, "assigned", NOW);
    const tampered = { ...valid, note: "assigned (edited)" };
    const coordinator = coordinatorWithServer(5_000, [tampered]);

    const result = coordinator.distribute([unit("u1")], NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("devices/conflict");
    expect(result.error.subsystem).toBe("devices");
    expect(coordinator.activeLeases()).toHaveLength(0);
    expect(coordinator.journalEntries()).toHaveLength(1);
    expect(coordinator.diagnostics(NOW).chainOk).toBe(false);
  });
});

describe("lease stealing and sweeping", () => {
  it("steals an expired lease held by an absent machine and journals the handoff", () => {
    const coordinator = coordinatorWithServer();
    expect(coordinator.distribute([unit("u1")], NOW).ok).toBe(true);

    expect(coordinator.sweepStolen(NOW + MINUTE)).toEqual([]);
    const stolen = coordinator.sweepStolen(NOW + 11 * MINUTE);
    expect(stolen).toEqual([{ workId: "u1", from: "home-server" }]);
    expect(coordinator.activeLeases()[0]?.state).toBe("stolen");
    expect(coordinator.journalEntries().at(-1)?.kind).toBe(JournalKind.Stolen);
    expect(coordinator.sweepStolen(NOW + 12 * MINUTE)).toEqual([]);
  });

  it("releases a lease and records the finish", () => {
    const coordinator = coordinatorWithServer();
    expect(coordinator.distribute([unit("u1")], NOW).ok).toBe(true);
    expect(coordinator.release("missing", NOW)).toBe(false);
    expect(coordinator.release("u1", NOW + MINUTE)).toBe(true);
    expect(coordinator.activeLeases()[0]?.state).toBe("released");
    expect(coordinator.journalEntries().at(-1)?.kind).toBe(JournalKind.Finished);
  });
});

describe("bounded journal and diagnostics", () => {
  it("keeps only the most recent entries", () => {
    const coordinator = coordinatorWithServer(2);
    for (const id of ["u1", "u2", "u3"]) {
      expect(coordinator.distribute([unit(id)], NOW).ok).toBe(true);
    }
    expect(coordinator.journalEntries()).toHaveLength(2);
    expect(verifyJournal(coordinator.journalEntries())).toBeNull();
    const diagnostics = coordinator.diagnostics(NOW);
    expect(diagnostics.chainOk).toBe(true);
    expect(diagnostics.journalEntries).toBe(2);
  });
});
