import { describe, expect, it } from "vitest";
import {
  DEVICE_PROFILES,
  DEVICE_ZONES,
  JournalKind,
  ROUTING_POLICY_RANKS,
  scoreMachine,
  deviceDiagnostics,
  distribute,
  handoffFor,
  heartbeatState,
  homeServerProfile,
  nextJournalEntry,
  localLaptopProfile,
  phonePrimaryProfile,
  routeWork,
  shouldSteal,
  verifyJournal,
  zoneViolation,
} from "@co-think/devices";
import type { Lease, MachineProfile, WorkUnit } from "@co-think/devices";

const NOW = 1_000_000;
const MINUTE = 60_000;

function unit(overrides: Partial<WorkUnit> = {}): WorkUnit {
  return {
    id: "u1",
    title: "Summarize notes",
    detail: "read the local notes",
    requires: { compute: 1, storage: 0, screen: 0, input: 0, network: 0, trusted: 0 },
    localityHint: "",
    spoonCost: 1,
    leaseMinutes: 10,
    tags: [],
    ...overrides,
  };
}

function machine(
  profile: MachineProfile,
  lastSeenAt: number = NOW,
  load = 0.2,
): { profile: MachineProfile; lastSeenAt: number; load: number } {
  return { profile, lastSeenAt, load };
}

describe("heartbeats", () => {
  it("classifies freshness into online, stale, and offline", () => {
    expect(heartbeatState(NOW, NOW)).toBe("online");
    expect(heartbeatState(NOW - 10 * MINUTE, NOW)).toBe("stale");
    expect(heartbeatState(NOW - 31 * MINUTE, NOW)).toBe("offline");
  });
});

describe("routing scores", () => {
  it("rewards capability fit, locality, low latency, and cheap machines", () => {
    const work = unit({ localityHint: "laptop", title: "Edit notes", detail: "local edits" });
    const laptop = scoreMachine(localLaptopProfile, NOW, 0.2, work, NOW, [], []);
    const phone = scoreMachine(phonePrimaryProfile, NOW, 0.2, work, NOW, [], []);
    expect(laptop.score).toBeGreaterThan(phone.score);
    expect(laptop.reasons).toContain("the data lives here");
    expect(laptop.score).toBe(76);
  });

  it("scores an offline machine at zero and ranks the rest", () => {
    const work = unit();
    const offline = scoreMachine(localLaptopProfile, NOW - 31 * MINUTE, 0, work, NOW, [], []);
    expect(offline.score).toBe(0);
    expect(offline.reasons).toContain("offline");

    const decision = routeWork(work, { now: NOW, machines: [machine(localLaptopProfile), machine(homeServerProfile)], leases: [] }, []);
    expect(decision.chosen).not.toBeNull();
    expect(decision.ranked.length).toBe(2);
    expect(decision.rationale).toContain("wins at");
    expect(decision.workId).toBe("u1");
  });
});

describe("forbidden zones", () => {
  it("matches a zone on the right machine only", () => {
    expect(DEVICE_ZONES.length).toBeGreaterThan(0);
    expect(zoneViolation(DEVICE_ZONES, "home-server", "Move local-finance records")?.pattern).toBe(
      "local-finance",
    );
    expect(zoneViolation(DEVICE_ZONES, "local-laptop", "Move local-finance records")).toBeNull();
  });

  it("hard-excludes a machine whose zone the work touches", () => {
    const work = unit({ title: "Move local-finance records", detail: "archive the files" });
    const excluded = scoreMachine(homeServerProfile, NOW, 0, work, NOW, DEVICE_ZONES, []);
    expect(excluded.score).toBe(0);
    expect(excluded.reasons.some((reason) => reason.includes("forbidden zone"))).toBe(true);

    const decision = routeWork(
      work,
      { now: NOW, machines: [machine(homeServerProfile), machine(localLaptopProfile)], leases: [] },
      DEVICE_ZONES,
    );
    expect(decision.chosen).toBe("local-laptop");
    expect(decision.excluded.some((entry) => entry.deviceId === "home-server")).toBe(true);
  });
});

describe("journal", () => {
  it("chains hashes and detects a tampered entry", () => {
    const first = nextJournalEntry(null, "local-laptop", "u1", JournalKind.Assigned, "assigned", NOW);
    const second = nextJournalEntry(first, "local-laptop", "u1", JournalKind.Started, "started", NOW + 1);
    expect(verifyJournal([first, second])).toBeNull();

    const tampered = [first, { ...second, note: "started (edited)" }];
    expect(verifyJournal(tampered)).toBe(second.seq);

    const reordered = [second, first];
    expect(verifyJournal(reordered)).toBe(second.seq);
  });
});

describe("leases", () => {
  it("prevents other machines from taking work under an active lease", () => {
    const work = unit();
    const activeLease: Lease = {
      workId: "u1",
      holder: "local-laptop",
      since: NOW - MINUTE,
      expiresAt: NOW + 10 * MINUTE,
      state: "held",
    };
    const blocked = scoreMachine(homeServerProfile, NOW, 0, work, NOW, [], [activeLease]);
    expect(blocked.score).toBe(0);
    expect(blocked.reasons.some((reason) => reason.includes("lease held"))).toBe(true);
    expect(shouldSteal(activeLease, NOW, NOW)).toBe(false);
  });

  it("allows a steal once the lease expires and the holder goes dark", () => {
    const expired: Lease = {
      workId: "u1",
      holder: "local-laptop",
      since: NOW - 20 * MINUTE,
      expiresAt: NOW - 10 * MINUTE,
      state: "held",
    };
    expect(shouldSteal(expired, NOW, NOW)).toBe(true);
    expect(shouldSteal({ ...expired, state: "released" }, NOW, NOW)).toBe(false);

    const justExpired: Lease = { ...expired, expiresAt: NOW - MINUTE };
    expect(shouldSteal(justExpired, NOW, NOW)).toBe(false);
    expect(shouldSteal(justExpired, NOW - 10 * MINUTE, NOW)).toBe(true);
  });

  it("hands off work with explicit re-verification", () => {
    const work = unit();
    const lease: Lease = {
      workId: "u1",
      holder: "local-laptop",
      since: NOW - 20 * MINUTE,
      expiresAt: NOW - 10 * MINUTE,
      state: "held",
    };
    const handoff = handoffFor(work, lease, "home-server", NOW);
    expect(handoff.from).toBe("local-laptop");
    expect(handoff.to).toBe("home-server");
    expect(handoff.workId).toBe("u1");
    expect(handoff.transferred).toContain("work state");
    expect(handoff.reverified).toContain("forbidden zones on the new machine");
  });
});

describe("distribution", () => {
  it("creates bundles, leases, and a valid journal chain", () => {
    const result = distribute({
      now: NOW,
      units: [unit({ id: "u1" }), unit({ id: "u2", title: "Index files", detail: "local index" })],
      machines: [machine(localLaptopProfile), machine(homeServerProfile), machine(phonePrimaryProfile)],
      leases: [],
      zones: [],
      journal: [],
    });
    expect(result.unassigned).toHaveLength(0);
    expect(result.decisions).toHaveLength(2);
    expect(result.newLeases).toHaveLength(2);
    expect(result.newLeases.every((lease) => lease.state === "held")).toBe(true);
    expect(result.newJournal).toHaveLength(2);
    expect(verifyJournal(result.newJournal)).toBeNull();
    expect(result.bundles.reduce((sum, bundle) => sum + bundle.units.length, 0)).toBe(2);

    const chosen = result.decisions[0].chosen ?? "";
    const others = DEVICE_PROFILES.filter((profile) => profile.id !== chosen).map((profile) => machine(profile));
    const secondAttempt = routeWork(
      unit(),
      { now: NOW, machines: others, leases: result.newLeases },
      [],
    );
    expect(secondAttempt.chosen).toBeNull();
  });

  it("records an unassigned unit and counts diagnostics", () => {
    const work = unit({ title: "Move local-finance records", detail: "archive the files" });
    const result = distribute({
      now: NOW,
      units: [work],
      machines: [machine(homeServerProfile)],
      leases: [],
      zones: DEVICE_ZONES,
      journal: [],
    });
    expect(result.unassigned).toHaveLength(1);
    expect(result.unassigned[0].id).toBe("u1");
    expect(result.newLeases).toHaveLength(0);
    expect(result.newJournal[0].kind).toBe(JournalKind.Failed);

    const diagnostics = deviceDiagnostics({
      now: NOW,
      machines: [machine(localLaptopProfile, NOW), machine(homeServerProfile, NOW - 10 * MINUTE), machine(phonePrimaryProfile, NOW - 31 * MINUTE)],
      journal: result.newJournal,
      leases: result.newLeases,
      zones: DEVICE_ZONES,
    });
    expect(diagnostics.online).toBe(1);
    expect(diagnostics.stale).toBe(1);
    expect(diagnostics.offline).toBe(1);
    expect(diagnostics.activeLeases).toBe(0);
    expect(diagnostics.zones).toBe(DEVICE_ZONES.length);
  });
});

describe("routing policies", () => {
  it("prefers local candidates under the locality policy", () => {
    const candidates = [
      { deviceId: "phone-primary", score: 80, reasons: ["clean fit"] },
      { deviceId: "local-laptop", score: 60, reasons: ["the data lives here"] },
    ];
    const ranked = ROUTING_POLICY_RANKS["locality-first"](candidates);
    expect(ranked[0].deviceId).toBe("local-laptop");
    expect(ROUTING_POLICY_RANKS["capability-first"](candidates)[0].deviceId).toBe("phone-primary");
  });
});
