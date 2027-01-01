import { describe, expect, it } from "vitest";
import {
  consolidate,
  dedupe,
  expire,
  mergePair,
  mergeSimilar,
  mergedConfidence,
  mergedSalience,
  survivorOf,
} from "@co-think/memory";
import { DAY, NOW, recordOf } from "./fixtures.js";

describe("merge rules", () => {
  it("picks a survivor by salience, then confidence, then recency, then id", () => {
    const low = recordOf({ id: "a", salience: 0.4 });
    const high = recordOf({ id: "b", salience: 0.8 });
    expect(survivorOf(low, high, NOW).id).toBe("b");
    const confident = recordOf({ id: "c", salience: 0.8, confidence: 0.95 });
    expect(survivorOf(high, confident, NOW).id).toBe("c");
    const newer = recordOf({ id: "d", salience: 0.8, confidence: 0.95, createdAt: NOW + DAY });
    expect(survivorOf(confident, newer, NOW).id).toBe("d");
    const sameA = recordOf({ id: "e", salience: 0.8, confidence: 0.95, createdAt: NOW + DAY });
    expect(survivorOf(newer, sameA, NOW).id).toBe("d");
  });

  it("merges salience and confidence toward the stronger side", () => {
    expect(mergedSalience(0.6, 0.4)).toBeCloseTo(0.64, 6);
    expect(mergedSalience(1, 1)).toBe(1);
    expect(mergedConfidence(0.8, 0.5)).toBeCloseTo(0.85, 6);
    expect(mergedConfidence(0.995, 0.9)).toBeLessThanOrEqual(0.995);
  });

  it("merges exact and near duplicates and refuses the rest", () => {
    const a = recordOf({ id: "a", fingerprint: "fp_a", salience: 0.5, confidence: 0.7, createdAt: NOW - 10 * DAY });
    const b = recordOf({ id: "b", fingerprint: "fp_b", salience: 0.8, confidence: 0.8, createdAt: NOW - 5 * DAY });
    const exact = mergePair(a, { ...b, fingerprint: "fp_a" }, NOW);
    expect(exact?.outcome.reason).toBe("duplicate");
    expect(exact?.outcome.kept).toBe("b");
    expect(exact?.outcome.merged).toBe("a");
    expect(exact?.record.salience).toBeGreaterThan(0.8);
    expect(exact?.record.mergedFrom).toContain("a");

    const near = mergePair(a, { ...b, content: a.content }, NOW);
    expect(near?.outcome.reason).toBe("near-duplicate");

    expect(mergePair(a, recordOf({ id: "c", content: "a completely different sentence about trains", fingerprint: "fp_c" }), NOW)).toBeNull();
    expect(mergePair(a, recordOf({ id: "d", kind: "preference", fingerprint: "fp_a" }), NOW)).toBeNull();
    expect(mergePair(a, a, NOW)).toBeNull();
  });

  it("preserves links, tags, payload, and history through a merge", () => {
    const a = recordOf({ id: "a", fingerprint: "same", links: ["x"], tags: ["one"], payload: { a: 1 }, recallCount: 2, mergedFrom: ["old"] });
    const b = recordOf({ id: "b", fingerprint: "same", links: ["y", "x"], tags: ["two"], payload: { b: 2 }, recallCount: 3 });
    const result = mergePair(a, b, NOW);
    expect(result).not.toBeNull();
    const record = result!.record;
    expect([...record.links].sort()).toEqual(["x", "y"]);
    expect([...record.tags].sort()).toEqual(["one", "two"]);
    expect(record.payload).toEqual({ a: 1, b: 2 });
    expect(record.recallCount).toBe(5);
    expect(record.mergedFrom).toContain("old");
    expect(record.mergedFrom).toContain(result!.outcome.merged);
  });
});

describe("consolidation passes", () => {
  it("dedupes exact fingerprints", () => {
    const a = recordOf({ id: "a", fingerprint: "dup", salience: 0.4 });
    const b = recordOf({ id: "b", fingerprint: "dup", salience: 0.9 });
    const c = recordOf({ id: "c", fingerprint: "other" });
    const result = dedupe([a, b, c], NOW);
    expect(result.records.map((r) => r.id).sort()).toEqual(["b", "c"]);
    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]!.reason).toBe("duplicate");
  });

  it("merges near-duplicates pairwise in id order", () => {
    const a = recordOf({ id: "a", fingerprint: "fa", content: "The weekly review moves to Sunday evenings" });
    const b = recordOf({ id: "b", fingerprint: "fb", content: "The weekly review moves to Sunday evenings" });
    const c = recordOf({ id: "c", fingerprint: "fc", content: "An unrelated note about the printer" });
    const result = mergeSimilar([a, b, c], NOW);
    expect(result.records).toHaveLength(2);
    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]!.reason).toBe("near-duplicate");
  });

  it("archives expired records instead of deleting them", () => {
    const old = recordOf({ id: "old", salience: 0.05, stabilityDays: 1, createdAt: NOW - 1000 * DAY });
    const healthy = recordOf({ id: "healthy" });
    const result = expire([old, healthy], NOW);
    expect(result.expired).toEqual(["old"]);
    expect(result.records.find((r) => r.id === "old")?.status).toBe("archived");
    expect(result.records.find((r) => r.id === "old")?.archivedAt).toBe(NOW);
    expect(result.records.find((r) => r.id === "healthy")).toBe(healthy);
    expect(expire([healthy], NOW).expired).toEqual([]);
  });

  it("leaves quarantined and archived records untouched", () => {
    const parked = recordOf({ id: "q", status: "quarantined", salience: 0.5 });
    const archived = recordOf({ id: "z", status: "archived", salience: 0.5 });
    const active = recordOf({ id: "a" });
    const report = consolidate([parked, archived, active], NOW);
    expect(report.records.map((r) => r.id)).toEqual(["q", "z", "a"]);
    expect(report.merged).toHaveLength(0);
    expect(report.expired).toHaveLength(0);
  });

  it("runs dedupe, merge, and expiry in one deterministic pass", () => {
    const dupA = recordOf({ id: "a", fingerprint: "dup", salience: 0.4 });
    const dupB = recordOf({ id: "b", fingerprint: "dup", salience: 0.9 });
    const nearA = recordOf({ id: "c", fingerprint: "fc", content: "A note about the reading list", salience: 0.5 });
    const nearB = recordOf({ id: "d", fingerprint: "fd", content: "A note about the reading list", salience: 0.5 });
    const old = recordOf({ id: "e", content: "An ancient unrelated note about the attic", salience: 0.05, stabilityDays: 1, createdAt: NOW - 1000 * DAY });
    const report = consolidate([dupA, dupB, nearA, nearB, old], NOW);
    expect(report.merged).toHaveLength(2);
    expect(report.expired).toEqual(["e"]);
    expect(report.records).toHaveLength(3);
    // Deterministic: the same input and time produce the same ids.
    const again = consolidate([dupA, dupB, nearA, nearB, old], NOW);
    expect(again.records.map((r) => r.id)).toEqual(report.records.map((r) => r.id));
  });
});
