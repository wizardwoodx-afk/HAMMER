import { describe, expect, it } from "vitest";
import {
  REVIEW_LADDER_DAYS,
  isDueForReview,
  nextReviewAt,
  reinforceAll,
  reinforcementAmount,
  reinforcedRecord,
  reinforcedSalience,
  reinforcedStability,
  reviewIntervalDays,
} from "@co-think/memory";
import { DAY, NOW, recordOf } from "./fixtures.js";

describe("reinforcement math", () => {
  it("lifts salience by a share of the remaining headroom", () => {
    expect(reinforcedSalience(0.5, 0.2)).toBeCloseTo(0.6, 6);
    expect(reinforcedSalience(0.9, 1)).toBeCloseTo(1, 6);
    expect(reinforcedSalience(0.5, 0)).toBe(0.5);
  });

  it("grows stability up to a ceiling", () => {
    expect(reinforcedStability(10, 7, 365)).toBe(17);
    expect(reinforcedStability(360, 7, 365)).toBe(365);
    expect(reinforcedStability(0, 5, 365)).toBe(5.5);
  });

  it("diminishes the gain as recalls accumulate", () => {
    const fresh = reinforcementAmount(recordOf({ recallCount: 0 }));
    const used = reinforcementAmount(recordOf({ recallCount: 10 }));
    const maxed = reinforcementAmount(recordOf({ recallCount: 100 }));
    expect(fresh).toBeGreaterThan(used);
    expect(used).toBeGreaterThanOrEqual(maxed);
    expect(maxed).toBeGreaterThan(0);
  });
});

describe("recall updates", () => {
  it("applies one recall to a record immutably", () => {
    const record = recordOf({ recallCount: 2, salience: 0.5, stabilityDays: 60 });
    const updated = reinforcedRecord(record, NOW + DAY);
    expect(updated).not.toBe(record);
    expect(record.recallCount).toBe(2);
    expect(updated.recallCount).toBe(3);
    expect(updated.lastRecalledAt).toBe(NOW + DAY);
    expect(updated.updatedAt).toBe(NOW + DAY);
    expect(updated.salience).toBeGreaterThan(record.salience);
    expect(updated.stabilityDays).toBeGreaterThan(record.stabilityDays);
  });

  it("walks the review ladder by recall count", () => {
    expect(REVIEW_LADDER_DAYS).toEqual([1, 3, 7, 21, 60]);
    expect(reviewIntervalDays(0)).toBe(1);
    expect(reviewIntervalDays(2)).toBe(7);
    expect(reviewIntervalDays(99)).toBe(60);
    const record = recordOf({ createdAt: NOW, recallCount: 2 });
    expect(nextReviewAt(record)).toBe(NOW + 7 * DAY);
    expect(isDueForReview(record, NOW + 6 * DAY)).toBe(false);
    expect(isDueForReview(record, NOW + 7 * DAY)).toBe(true);
    expect(isDueForReview({ ...record, status: "archived" }, NOW + 8 * DAY)).toBe(false);
  });

  it("reinforces a set by id in one pass", () => {
    const a = recordOf({ id: "a" });
    const b = recordOf({ id: "b" });
    const result = reinforceAll([a, b], ["b", "missing"], NOW + DAY);
    expect(result.reinforced.map((r) => r.id)).toEqual(["b"]);
    expect(result.records.find((r) => r.id === "a")).toBe(a);
    expect(result.records.find((r) => r.id === "b")?.recallCount).toBe(1);
  });
});
