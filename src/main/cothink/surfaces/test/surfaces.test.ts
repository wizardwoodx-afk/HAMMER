import { describe, expect, it } from "vitest";
import {
  BUILTIN_STRATEGIES,
  FactKind,
  SURFACE_KINDS,
  SurfaceStore,
  combinedScore,
  confidence,
  confidenceGrade,
  corroborationWins,
  freshness,
  freshnessTier,
  guessKind,
  overlaps,
  reliabilityOf,
} from "@co-think/surfaces";

const NOW = Date.parse("2026-11-19T12:00:00.000Z");
const DAY = 86_400_000;

function store(now = NOW): SurfaceStore {
  return new SurfaceStore({ schemas: SURFACE_KINDS, strategies: BUILTIN_STRATEGIES, now });
}

function dayKeyOf(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

describe("grading helpers", () => {
  it("grades confidence and freshness into their bands", () => {
    expect(confidenceGrade(0.95)).toBe("A");
    expect(confidenceGrade(0.8)).toBe("B");
    expect(confidenceGrade(0.6)).toBe("C");
    expect(confidenceGrade(0.4)).toBe("D");
    expect(confidenceGrade(0.2)).toBe("E");
    expect(freshnessTier(0.1)).toBe("fresh");
    expect(freshnessTier(0.3)).toBe("recent");
    expect(freshnessTier(0.8)).toBe("aging");
    expect(freshnessTier(1.5)).toBe("stale");
    expect(freshnessTier(2.5)).toBe("expired");
  });

  it("combines confidence and freshness into reliability ratings", () => {
    const fresh = freshness(120, 5, "recent");
    expect(reliabilityOf(confidence(0.95, "high"), fresh)).toBe("trusted");
    expect(reliabilityOf(confidence(0.4, "low"), fresh)).toBe("weak");
    expect(reliabilityOf(confidence(0.2, "bad"), fresh)).toBe("quarantined");
    expect(reliabilityOf(confidence(0.95, "high"), freshness(1, 3, "old"))).toBe("quarantined");
  });

  it("detects word overlap and guesses a likely kind", () => {
    expect(overlaps("the weekly review moves to sunday", "the weekly review moves to monday")).toBe(true);
    expect(overlaps("alpha beta", "gamma delta")).toBe(false);
    expect(guessKind("Waiting on the registrar to confirm the room")).toBe("open-loop");
    expect(guessKind("chosen option, rejected alternative, reason recorded")).toBe("decision");
    expect(guessKind("a completely unrelated sentence")).toBeNull();
  });
});

describe("graded writes and queries", () => {
  it("grades a write with the kind's source prior and half-life", () => {
    const s = store();
    const rec = s.write({
      kind: "fact", statement: "The blue notebook contains the reading list.",
      source: "user-said", at: NOW,
    });
    expect(rec.confidence.value).toBe(0.9);
    expect(rec.confidence.grade).toBe("A");
    expect(rec.freshness.halfLifeDays).toBe(120);
    expect(rec.freshness.tier).toBe("fresh");
    expect(rec.domain).toBe("general");
  });

  it("ranks query hits by confidence and freshness and filters by reliability", () => {
    const s = store();
    const strong = s.write({
      kind: "fact", statement: "The blue notebook contains the reading list.",
      source: "user-said", at: NOW,
    });
    const weak = s.write({
      kind: "fact", statement: "A train ticket was purchased yesterday.",
      source: "inference", at: NOW - 60 * DAY,
    });

    const hits = s.query({ text: "" });
    expect(hits.map((h) => h.record.id)).toEqual([strong.id, weak.id]);
    expect(hits[0]!.reliability).toBe("trusted");
    expect(hits[1]!.reliability).toBe("weak");
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score);
    expect(combinedScore(strong)).toBe(0.9);
    expect(s.query({ text: "", minReliability: "trusted" }).map((h) => h.record.id)).toEqual([strong.id]);
  });

  it("restricts hits by kind, time window, and limit", () => {
    const s = store();
    s.write({ kind: "fact", statement: "The blue notebook contains the list.", source: "user-said", at: NOW - 2 * DAY });
    s.write({ kind: "fact", statement: "A train ticket was purchased.", source: "message", at: NOW });
    s.write({ kind: "open-loop", statement: "Waiting on the registrar to confirm the room.", source: "user-said", at: NOW });

    expect(s.query({ text: "", kinds: ["open-loop"] })).toHaveLength(1);
    expect(s.query({ text: "", since: NOW - DAY })).toHaveLength(2);
    expect(s.query({ text: "", limit: 1 })).toHaveLength(1);
  });
});

describe("merge and contradictions", () => {
  it("quarantines a superseded record after a confidence merge", () => {
    const s = store();
    const low = s.write({
      kind: "fact", statement: "The weekly review moves to Sunday evenings",
      source: "inference", at: NOW - DAY,
    });
    const high = s.write({
      kind: "fact", statement: "The weekly review moves to Sunday evenings",
      source: "user-said", at: NOW,
    });
    expect(s.byId(low.id)?.quarantined).toBe(true);
    expect(s.byId(high.id)?.quarantined).toBe(false);
    expect(s.query({ text: "weekly" }).map((h) => h.record.id)).toEqual([high.id]);
  });

  it("routes an unresolved contradiction to human review", () => {
    const s = new SurfaceStore({
      schemas: { fact: { ...FactKind, contradictionPolicy: "ask-user" } },
      strategies: BUILTIN_STRATEGIES,
      now: NOW,
    });
    s.write({
      kind: "fact", statement: "The weekly review moves to Sunday evenings",
      source: "user-said", at: NOW - DAY,
    });
    s.write({
      kind: "fact", statement: "The weekly review moves to Monday mornings",
      source: "user-said", at: NOW,
    });
    const contradictions = s.allContradictions();
    expect(contradictions).toHaveLength(1);
    expect(contradictions[0]!.resolution).toBe("needs-human");
    expect(contradictions[0]!.statement).toContain("Sunday evenings");
  });

  it("picks the more corroborated record with the dedicated strategy", () => {
    const s = store();
    const a = s.write({ kind: "fact", statement: "Alpha beta gamma statement", source: "user-said", at: NOW - DAY });
    const b = s.write({
      kind: "fact", statement: "Delta epsilon zeta statement", source: "user-said", at: NOW,
      corroborates: [a.id],
    });
    expect(corroborationWins(a, b)?.kept).toBe(b.id);
  });

  it("quarantines the incoming record when the merge supersedes it", () => {
    const s = store();
    s.write({ kind: "fact", statement: "The weekly review moves to Sunday evenings", source: "user-said", at: NOW });
    const incoming = s.write({
      kind: "fact", statement: "The weekly review moves to Sunday evenings", source: "inference", at: NOW - DAY,
    });
    expect(s.byId(incoming.id)?.quarantined).toBe(true);
    expect(s.query({ text: "weekly" }).map((h) => h.record.id)).not.toContain(incoming.id);
  });

  it("keeps one record when the same content-addressed write arrives twice", () => {
    const s = store();
    const write = { kind: "fact", statement: "The roof was inspected in May.", source: "document", at: NOW } as const;
    const first = s.write(write);
    const second = s.write(write);
    expect(second.id).toBe(first.id);
    expect(s.snapshot()).toHaveLength(1);
    expect(s.allContradictions()).toHaveLength(0);
  });
});

describe("day delete and state", () => {
  it("deletes a day's raw records but preserves derived facts", () => {
    const s = store();
    const day = dayKeyOf(NOW);
    const raw = s.write({
      kind: "fact", statement: "Captured a receipt from the printer.",
      source: "capture", at: NOW,
    });
    const fact = s.write({
      kind: "fact", statement: "The printer needs new toner.",
      source: "document", at: NOW, derived: true,
    });
    const otherDay = s.write({
      kind: "fact", statement: "The lease was signed last spring.",
      source: "document", at: NOW + DAY,
    });

    const removed = s.deleteDay(day);
    expect(removed.map((r) => r.id)).toEqual([raw.id]);
    expect(s.byId(raw.id)).toBeNull();
    expect(s.byId(fact.id)).not.toBeNull();
    expect(s.byId(otherDay.id)).not.toBeNull();
    expect(s.diagnostics().records).toBe(2);
  });

  it("returns aged open loops and all records of a kind", () => {
    const s = store();
    s.write({
      kind: "open-loop", statement: "Waiting on the registrar to confirm the room.",
      source: "user-said", at: NOW - 40 * DAY,
    });
    s.write({
      kind: "open-loop", statement: "Reimbursement for the conference fee not filed yet.",
      source: "capture", at: NOW,
    });
    expect(s.byKind("open-loop")).toHaveLength(2);
    expect(s.agedOpenLoops(30)).toHaveLength(1);
  });

  it("snapshots and restores whole store state", () => {
    const s = store();
    const first = s.write({ kind: "fact", statement: "A durable fact about housing.", source: "document", at: NOW - DAY });
    const snapshot = s.snapshot();
    s.write({ kind: "fact", statement: "A later unrelated observation.", source: "capture", at: NOW });
    expect(s.snapshot()).toHaveLength(2);

    s.restore(snapshot);
    expect(s.snapshot()).toHaveLength(1);
    expect(s.byId(first.id)).not.toBeNull();
  });

  it("reports diagnostics after writes and deletes", () => {
    const s = store();
    s.write({ kind: "fact", statement: "A fact about reading habits.", source: "user-said", at: NOW - 10 * DAY });
    const diag = s.diagnostics();
    expect(diag.records).toBe(1);
    expect(diag.byKind["fact"]).toBe(1);
    expect(diag.oldestDays).toBe(10);
    expect(diag.quarantined).toBe(0);
  });
});
