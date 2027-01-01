import { describe, expect, it } from "vitest";
import {
  DEFAULT_RANK_PROFILE,
  PROFILE_RANKS,
  PROFILE_REGISTRY,
  RADAR_SOURCES,
  RANK_PROFILES,
  SOURCE_BRIEFS,
  SOURCE_REGISTRY,
  SweepIntent,
  balancedProfile,
  dueSources,
  energyLeanProfile,
  findIdFor,
  RadarEngine,
  rankWith,
  type RadarFind,
} from "@co-think/radar";

const NOW = Date.parse("2026-11-19T12:00:00.000Z");

function find(overrides: Partial<RadarFind> = {}): RadarFind {
  return {
    id: "f-1",
    sourceId: "grant-deadlines",
    at: NOW,
    kind: "opportunity",
    title: "Fellowship window",
    detail: "Two letters required.",
    expectedValue: 0.8,
    energyCost: 0.2,
    alignsWith: ["goal-a"],
    ...overrides,
  };
}

describe("sweep collection", () => {
  it("collects finds from several sources and records which were consulted", () => {
    const collected = [
      {
        sourceId: "grant-deadlines",
        finds: [
          find({ id: "o", kind: "opportunity" }),
          find({ id: "c", kind: "constraint" }),
        ],
      },
      {
        sourceId: "calendar-gaps",
        finds: [find({ id: "g", kind: "opportunity", sourceId: "calendar-gaps" })],
      },
    ];
    const engine = new RadarEngine();
    const both = engine.sweep(NOW, SweepIntent.Both, collected);
    expect(both.finds.map((f) => f.id)).toEqual(["o", "c", "g"]);
    expect(both.consulted).toEqual(["grant-deadlines", "calendar-gaps"]);
    expect(both.at).toBe(NOW);
    expect(both.intent).toBe(SweepIntent.Both);
  });

  it("filters collected finds by the sweep intent", () => {
    const collected = [
      {
        sourceId: "grant-deadlines",
        finds: [find({ id: "o", kind: "opportunity" }), find({ id: "c", kind: "constraint" })],
      },
    ];
    const engine = new RadarEngine();
    expect(engine.sweep(NOW, SweepIntent.Opportunity, collected).finds.map((f) => f.id)).toEqual(["o"]);
    expect(engine.sweep(NOW, SweepIntent.Constraint, collected).finds.map((f) => f.id)).toEqual(["c"]);
  });
});

describe("value and energy scoring", () => {
  it("raises rank with expected value and lowers it with energy cost", () => {
    const base = rankWith(find(), balancedProfile).rank;
    const highValue = rankWith(find({ expectedValue: 1 }), balancedProfile).rank;
    const highCost = rankWith(find({ energyCost: 0.9 }), balancedProfile).rank;
    expect(highValue).toBeGreaterThan(base);
    expect(highCost).toBeLessThan(base);
    expect(rankWith(find(), new RadarEngine().activeProfile()).rank).toBe(base);
  });

  it("explains the value and cost behind a rank", () => {
    const reason = new RadarEngine().rank(find({ expectedValue: 0.9, energyCost: 0.8 })).reason;
    expect(reason).toContain("value 0.90");
    expect(reason).toContain("cost 0.80");
  });
});

describe("closing windows", () => {
  it("ranks a find with a closing window higher and notes it in the reason", () => {
    const engine = new RadarEngine();
    const open = engine.rank(find());
    const closing = engine.rank(find({ windowClosesAt: NOW + 1_000 }));
    expect(closing.rank).toBeGreaterThan(open.rank);
    expect(closing.reason).toContain("window closing");
    expect(open.reason).not.toContain("window closing");
  });
});

describe("surface budget", () => {
  it("surfaces only up to the budget and holds the rest in rank order", () => {
    const engine = new RadarEngine({ profile: { ...balancedProfile, surfaceBudget: 1 } });
    const report = engine.sweep(NOW, SweepIntent.Both, [
      {
        sourceId: "grant-deadlines",
        finds: [
          find({ id: "a", expectedValue: 0.9 }),
          find({ id: "b", expectedValue: 0.5 }),
          find({ id: "c", expectedValue: 0.1 }),
        ],
      },
    ]);
    expect(report.surfaced).toHaveLength(1);
    expect(report.held).toHaveLength(2);
    expect(report.surfaced[0]!.find.id).toBe("a");
    expect(report.ranked.map((e) => e.find.id)).toEqual(["a", "b", "c"]);
  });
});

describe("ranking profiles", () => {
  it("orders a costly find differently under value-led and cost-led profiles", () => {
    const costly = find({ expectedValue: 0.9, energyCost: 0.8 });
    const balanced = rankWith(costly, balancedProfile).rank;
    const lean = rankWith(costly, energyLeanProfile).rank;
    expect(balanced).toBeGreaterThan(lean);
    expect(lean).toBe(0);
    expect(balancedProfile.costWeight).toBeLessThan(energyLeanProfile.costWeight);
  });

  it("switches the active profile used by the engine", () => {
    const engine = new RadarEngine();
    expect(engine.activeProfile().key).toBe(DEFAULT_RANK_PROFILE.key);
    engine.setProfile(energyLeanProfile);
    expect(engine.activeProfile().key).toBe("energy-lean");
  });
});

describe("never acts", () => {
  it("exposes no action methods and returns only the report fields", () => {
    const methods = Object.getOwnPropertyNames(RadarEngine.prototype);
    for (const name of ["act", "execute", "enact", "apply", "perform", "schedule", "dispatch", "trigger"]) {
      expect(methods).not.toContain(name);
    }
    const report = new RadarEngine().sweep(NOW, SweepIntent.Both, []);
    expect(Object.keys(report)).toEqual([
      "at",
      "intent",
      "consulted",
      "finds",
      "deduped",
      "ranked",
      "surfaced",
      "held",
    ]);
  });
});

describe("dedup", () => {
  it("keeps the first find per id within a sweep and counts the drops", () => {
    const collected = [
      { sourceId: "grant-deadlines", finds: [find({ id: "x" }), find({ id: "x" }), find({ id: "y" })] },
      { sourceId: "calendar-gaps", finds: [find({ id: "x", sourceId: "calendar-gaps" })] },
    ];
    const report = new RadarEngine().sweep(NOW, SweepIntent.Both, collected);
    expect(report.finds.map((f) => f.id)).toEqual(["x", "y"]);
    expect(report.deduped).toBe(2);
    expect(report.ranked).toHaveLength(2);
  });
});

describe("find ids and diagnostics", () => {
  it("builds deterministic ids that vary with input", () => {
    expect(findIdFor("s", "title", NOW)).toBe(findIdFor("s", "title", NOW));
    expect(findIdFor("s", "title", NOW)).not.toBe(findIdFor("s", "other", NOW));
    expect(findIdFor("s", "title", NOW)).not.toBe(findIdFor("t", "title", NOW));
    expect(findIdFor("s", "title", NOW)).toMatch(/^find_/);
  });

  it("reports counts over the sweeps held", () => {
    const engine = new RadarEngine({
      sources: RADAR_SOURCES,
      profile: { ...balancedProfile, surfaceBudget: 1 },
    });
    const collected = [
      { sourceId: "s1", finds: [find({ id: "1" }), find({ id: "2" }), find({ id: "3" })] },
    ];
    engine.sweep(NOW, SweepIntent.Both, collected);
    engine.sweep(NOW + 1, SweepIntent.Both, collected);
    expect(engine.diagnostics()).toEqual({
      sources: 2,
      sweeps: 2,
      finds: 6,
      deduped: 0,
      surfaced: 2,
      held: 4,
    });
  });
});

describe("history bounds", () => {
  it("keeps the retained sweeps bounded across many sweeps", () => {
    const engine = new RadarEngine();
    const collected = [{ sourceId: "s1", finds: [find({ id: "x" })] }];
    for (let i = 0; i < 600; i++) engine.sweep(NOW + i, SweepIntent.Both, collected);
    const diagnostics = engine.diagnostics();
    expect(diagnostics.sweeps).toBe(200);
    expect(diagnostics.finds).toBe(200);
  });
});

describe("representative defaults", () => {
  it("keeps two sources with cadence-aware due checks and briefs", () => {
    expect(RADAR_SOURCES).toHaveLength(2);
    expect(Object.keys(SOURCE_REGISTRY)).toEqual(["grant-deadlines", "calendar-gaps"]);
    expect(SOURCE_BRIEFS["grant-deadlines"]!("Fellowship")).toContain("Fellowship");
    expect(dueSources({ "grant-deadlines": NOW - 2_000 * 60_000, "calendar-gaps": NOW - 100 * 60_000 }, NOW)).toEqual([
      "grant-deadlines",
    ]);
  });

  it("keeps two profiles with working rank functions", () => {
    expect(RANK_PROFILES).toHaveLength(2);
    expect(Object.keys(PROFILE_REGISTRY)).toEqual(["balanced", "energy-lean"]);
    expect(DEFAULT_RANK_PROFILE.key).toBe(balancedProfile.key);
    expect(PROFILE_RANKS["energy-lean"]!(find()).rank).toBeGreaterThan(0);
  });
});
