import { describe, expect, it } from "vitest";
import {
  BUILTIN_STRATEGIES,
  SurfaceStore,
  decayedCorroboration,
  evidenceWeighted,
  promoteFresh,
  protectDecisions,
} from "@co-think/surfaces";
import type { SurfaceRecord } from "@co-think/surfaces";

const NOW = Date.parse("2026-11-19T12:00:00.000Z");
const DAY = 86_400_000;

function record(overrides: Partial<SurfaceRecord> = {}): SurfaceRecord {
  const base: SurfaceRecord = {
    id: "surf_base",
    kind: "decision",
    statement: "The weekly review moves to Sunday evenings",
    source: "user-said",
    at: NOW,
    confidence: { value: 0.8, grade: "B", basis: "test" },
    freshness: { tier: "fresh", consumed: 0, halfLifeDays: 180, basis: "test" },
    payload: {},
    corroborates: [],
    contradicts: [],
    quarantined: false,
    domain: "general",
  };
  return { ...base, ...overrides };
}

describe("extended reconciliation strategies", () => {
  it("weighs confidence against freshness", () => {
    const stale = record({ id: "a", confidence: { value: 0.7, grade: "C", basis: "t" }, freshness: { tier: "stale", consumed: 1.5, halfLifeDays: 30, basis: "t" } });
    const fresh = record({ id: "b", confidence: { value: 0.7, grade: "C", basis: "t" }, freshness: { tier: "fresh", consumed: 0, halfLifeDays: 30, basis: "t" } });
    expect(evidenceWeighted(stale, fresh)?.kept).toBe("b");
    expect(evidenceWeighted(fresh, stale)?.kept).toBe("b");
    const twin = record({ id: "c", confidence: stale.confidence, freshness: stale.freshness });
    expect(evidenceWeighted(stale, twin)).toBeNull();
    expect(evidenceWeighted(stale, record({ id: "d", kind: "fact" }))).toBeNull();
  });

  it("discounts corroboration by freshness", () => {
    const staleMany = record({
      id: "a",
      freshness: { tier: "stale", consumed: 1.5, halfLifeDays: 30, basis: "t" },
      corroborates: ["x", "y", "z"],
    });
    const freshFew = record({
      id: "b",
      freshness: { tier: "fresh", consumed: 0, halfLifeDays: 30, basis: "t" },
      corroborates: ["x", "y"],
    });
    expect(decayedCorroboration(staleMany, freshFew)?.kept).toBe("b");
    expect(decayedCorroboration(freshFew, freshFew)).toBeNull();
  });

  it("protects a decision unless the newcomer is strictly more confident", () => {
    const decision = record({ id: "d1", confidence: { value: 0.9, grade: "A", basis: "t" } });
    const weaker = record({ id: "d2", at: NOW + DAY, confidence: { value: 0.6, grade: "C", basis: "t" } });
    const stronger = record({ id: "d3", at: NOW + DAY, confidence: { value: 0.95, grade: "A", basis: "t" } });
    expect(protectDecisions(decision, weaker)).toMatchObject({ kept: "d1", superseded: [] });
    expect(protectDecisions(decision, stronger)?.kept).toBe("d3");
    expect(protectDecisions(record({ kind: "fact" }), weaker)).toBeNull();
  });

  it("promotes a fresh record at comparable confidence only", () => {
    const old = record({ id: "a", freshness: { tier: "aging", consumed: 0.7, halfLifeDays: 30, basis: "t" } });
    const fresh = record({ id: "b", confidence: { value: 0.76, grade: "B", basis: "t" }, freshness: { tier: "fresh", consumed: 0, halfLifeDays: 30, basis: "t" } });
    expect(promoteFresh(old, fresh)?.kept).toBe("b");
    const thin = record({ id: "c", confidence: { value: 0.5, grade: "D", basis: "t" }, freshness: { tier: "fresh", consumed: 0, halfLifeDays: 30, basis: "t" } });
    expect(promoteFresh(old, thin)).toBeNull();
    expect(promoteFresh(fresh, old)).toBeNull();
  });

  it("registers every strategy in the builtin table", () => {
    for (const key of ["evidence-weighted", "decayed-corroboration", "protect-decisions", "promote-fresh"]) {
      expect(BUILTIN_STRATEGIES[key]).toBeTypeOf("function");
    }
  });

  it("drives a store configured with the protected-decisions default", () => {
    const store = new SurfaceStore({
      schemas: {
        decision: {
          kind: "decision", name: "Decision", domain: "general", description: "d",
          fields: [], priors: { "user-said": 0.9, document: 0.8, calendar: 0.3, message: 0.8, capture: 0.7, inference: 0.4 },
          halfLifeDays: 180, seasonRule: "slow", mergeDefault: "protect-decisions",
          contradictionPolicy: "ask-user", seeds: [],
        },
      },
      strategies: BUILTIN_STRATEGIES,
      now: NOW,
    });
    const first = store.write({ kind: "decision", statement: "Weekly review moves to Sunday evenings", source: "user-said", at: NOW });
    const second = store.write({ kind: "decision", statement: "Weekly review moves to Sunday evenings", source: "inference", at: NOW + DAY });
    expect(store.byId(first.id)?.quarantined).toBe(false);
    expect(store.byId(second.id)?.quarantined).toBe(false);
  });
});
