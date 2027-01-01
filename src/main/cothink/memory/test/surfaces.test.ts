import { describe, expect, it } from "vitest";
import {
  MEMORY_KINDS,
  MEMORY_KIND_TRAITS,
  MEMORY_SURFACE_KINDS,
  MEMORY_SURFACE_KIND_LIST,
  memorySurfaceKindFor,
  memorySurfaceSummary,
  memoryToSurface,
  gradeMemory,
  priorsFor,
  reconcileMemory,
  surfaceKindOf,
  surfaceSchemaOf,
  surfaceSourceOf,
} from "@co-think/memory";
import { isSurfaceKind } from "@co-think/surfaces";
import { DAY, NOW, recordOf } from "./fixtures.js";

describe("kind mapping", () => {
  it("maps every memory kind to a distinct surface kind", () => {
    const mapped = MEMORY_KINDS.map(surfaceKindOf);
    expect(new Set(mapped).size).toBe(8);
    for (const kind of mapped) expect(isSurfaceKind(kind)).toBe(true);
    expect(surfaceKindOf("episode")).toBe("episode");
    expect(surfaceKindOf("commitment")).toBe("commitment");
  });

  it("maps every memory source to a surface source", () => {
    expect(surfaceSourceOf("user-said")).toBe("user-said");
    expect(surfaceSourceOf("tool")).toBe("document");
    expect(surfaceSourceOf("inference")).toBe("inference");
  });
});

describe("schemas", () => {
  it("builds one complete schema per memory kind", () => {
    expect(MEMORY_SURFACE_KIND_LIST).toHaveLength(8);
    for (const kind of MEMORY_KINDS) {
      const schema = MEMORY_SURFACE_KINDS[kind];
      expect(memorySurfaceKindFor(kind)).toBe(schema);
      expect(schema.kind).toBe(surfaceKindOf(kind));
      expect(schema.halfLifeDays).toBe(MEMORY_KIND_TRAITS[kind].halfLifeDays);
      expect(schema.fields.length).toBeGreaterThan(0);
      expect(Object.keys(schema.priors)).toHaveLength(6);
      expect(schema.seeds).toEqual([]);
      expect(schema.mergeDefault.length).toBeGreaterThan(0);
      expect(schema.seasonRule).toContain(kind);
    }
    expect(surfaceSchemaOf("procedure").fields.some((f) => f.name === "steps" && f.required)).toBe(true);
  });

  it("tweaks priors per kind without losing the shared set", () => {
    expect(priorsFor("fact")["user-said"]).toBe(0.9);
    expect(priorsFor("commitment")["user-said"]).toBe(0.95);
    expect(priorsFor("place").inference).toBe(0.3);
    expect(Object.keys(priorsFor("preference"))).toHaveLength(6);
  });
});

describe("grading bridge", () => {
  it("grades a fresh memory as a trusted surface record", () => {
    const record = recordOf({ links: ["other"] });
    const graded = memoryToSurface(record, NOW);
    expect(graded.surface.id).toBe(record.id);
    expect(graded.surface.kind).toBe("fact");
    expect(graded.surface.statement).toBe(record.content);
    expect(graded.surface.confidence.grade).toBe("A");
    expect(graded.surface.freshness.tier).toBe("fresh");
    expect(graded.surface.corroborates).toEqual(["other"]);
    expect(graded.surface.derived).toBe(false);
    expect(graded.reliability).toBe("trusted");
    expect(graded.effectiveSalience).toBeGreaterThan(0);

    const gradedAgain = gradeMemory(record, NOW);
    expect(gradedAgain.confidence).toEqual(graded.surface.confidence);
    expect(gradedAgain.freshness).toEqual(graded.surface.freshness);
    expect(gradedAgain.reliability).toBe(graded.reliability);
  });

  it("reflects staleness, quarantine, and derived kinds", () => {
    const old = memoryToSurface(recordOf({ createdAt: NOW - 200 * DAY }), NOW);
    expect(old.surface.freshness.tier).toBe("stale");
    expect(old.reliability).toBe("weak");

    const parked = memoryToSurface(recordOf({ status: "quarantined" }), NOW);
    expect(parked.surface.quarantined).toBe(true);

    expect(memoryToSurface(recordOf({ kind: "insight" }), NOW).surface.derived).toBe(true);
    expect(memoryToSurface(recordOf({ kind: "procedure" }), NOW).surface.derived).toBe(true);
    expect(memoryToSurface(recordOf({ kind: "episode" }), NOW).surface.domain).toBe("personal");
  });
});

describe("reconciliation", () => {
  it("uses the kind's default strategy and honors an explicit one", () => {
    const existing = recordOf({ id: "a", confidence: 0.9, createdAt: NOW });
    const incoming = recordOf({ id: "b", confidence: 0.5, createdAt: NOW + DAY });
    const byDefault = reconcileMemory(existing, incoming, NOW);
    expect(byDefault?.kept).toBe("a");
    expect(byDefault?.superseded).toContain("b");

    const newest = reconcileMemory(existing, incoming, NOW, "newest-wins");
    expect(newest?.kept).toBe("b");

    expect(reconcileMemory(existing, recordOf({ id: "c", kind: "preference" }), NOW, "newest-wins")).toBeNull();
    expect(reconcileMemory(existing, existing, NOW)).toBeNull();
  });
});

describe("summary", () => {
  it("counts kinds, reliability, quarantine, and mean salience", () => {
    const records = [
      recordOf({ id: "a" }),
      recordOf({ id: "b", kind: "fact" }),
      recordOf({ id: "c", kind: "preference" }),
      recordOf({ id: "d", kind: "insight", status: "quarantined" }),
    ];
    const summary = memorySurfaceSummary(records, NOW);
    expect(summary.records).toBe(4);
    expect(summary.byKind.fact).toBe(2);
    expect(summary.byKind.preference).toBe(1);
    expect(summary.byKind.insight).toBe(1);
    expect(summary.quarantined).toBe(1);
    expect(summary.byReliability.trusted).toBeGreaterThan(0);
    expect(summary.meanSalience).toBeGreaterThan(0);
    expect(memorySurfaceSummary([], NOW)).toMatchObject({ records: 0, meanSalience: 0, quarantined: 0 });
  });
});
