import { describe, expect, it } from "vitest";
import {
  ageDays,
  daysUntilBelow,
  decayFactor,
  decayReading,
  decaySweep,
  decayedSalience,
  effectiveSalience,
  expiryCandidates,
  projectSalience,
} from "@co-think/memory";
import { DAY, NOW, recordOf } from "./fixtures.js";

describe("decay primitives", () => {
  it("measures age in days without going negative", () => {
    expect(ageDays(NOW - 2 * DAY, NOW)).toBe(2);
    expect(ageDays(NOW + DAY, NOW)).toBe(0);
  });

  it("halves per stability window", () => {
    expect(decayFactor(0, 30)).toBe(1);
    expect(decayFactor(30, 30)).toBeCloseTo(0.5, 10);
    expect(decayFactor(60, 30)).toBeCloseTo(0.25, 10);
    // A zero stability still decays against the half-day guard.
    expect(decayFactor(1, 0)).toBeLessThan(1);
  });

  it("decays toward the floor, never through it", () => {
    expect(decayedSalience(1, 60, 30, 0)).toBeCloseTo(0.25, 6);
    expect(decayedSalience(1, 100_000, 30, 0.1)).toBeCloseTo(0.1, 6);
    expect(decayedSalience(0.01, 60, 30, 0.1)).toBe(0.01);
  });
});

describe("record readings", () => {
  it("reads one record and a batch", () => {
    const record = recordOf({ createdAt: NOW - 60 * DAY, salience: 0.6, stabilityDays: 60 });
    const reading = decayReading(record, NOW);
    expect(reading.ageDays).toBe(60);
    expect(reading.stabilityDays).toBe(60);
    expect(reading.effectiveSalience).toBeCloseTo(0.31, 2);
    expect(reading.lostSalience).toBeGreaterThan(0);
    expect(decaySweep([record], NOW)).toHaveLength(1);
    expect(effectiveSalience(record, NOW)).toBe(reading.effectiveSalience);
  });

  it("falls back to the default stability for a non-positive record", () => {
    const record = recordOf({ stabilityDays: 0, createdAt: NOW - 30 * DAY });
    const reading = decayReading(record, NOW);
    expect(reading.stabilityDays).toBe(30);
  });
});

describe("projection and expiry", () => {
  it("projects forward and inverts the decay curve", () => {
    const record = recordOf({ createdAt: NOW, salience: 0.8, stabilityDays: 30 });
    expect(projectSalience(record, 0, NOW)).toBeCloseTo(effectiveSalience(record, NOW), 6);
    expect(projectSalience(record, 30, NOW)).toBeLessThan(projectSalience(record, 15, NOW));
    const days = daysUntilBelow(record, 0.5, NOW);
    expect(days).toBeGreaterThan(0);
    expect(days).toBeLessThan(30);
    expect(daysUntilBelow(record, 0.01, NOW)).toBe(Number.POSITIVE_INFINITY);
    expect(daysUntilBelow(recordOf({ salience: 0.1 }), 0.5, NOW)).toBe(0);
  });

  it("lists expired records weakest first", () => {
    const nearlyGone = recordOf({ id: "a", salience: 0.1, stabilityDays: 10, createdAt: NOW - 50 * DAY });
    const gone = recordOf({ id: "b", salience: 0.1, stabilityDays: 10, createdAt: NOW - 100 * DAY });
    const healthy = recordOf({ id: "c", salience: 0.9, stabilityDays: 365, createdAt: NOW });
    const archived = recordOf({ id: "d", salience: 0.01, stabilityDays: 1, createdAt: NOW - 5000 * DAY, status: "archived" });
    const expired = expiryCandidates([nearlyGone, gone, healthy, archived], NOW);
    expect(expired.map((r) => r.id)).toEqual(["b", "a"]);
  });
});
