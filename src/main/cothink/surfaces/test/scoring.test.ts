import { describe, expect, it } from "vitest";
import {
  CONFIDENCE_EPS,
  agedCorroborationBoost,
  applyEvidence,
  bayesChain,
  blend,
  blendHalfLives,
  clamp01,
  contradictionPenalty,
  corroborationBoost,
  daysUntilDecay,
  decayByHalfLife,
  distanceToNextGrade,
  effectiveSampleSize,
  gradeMidpoint,
  likelihoodRatio,
  linearPooling,
  logit,
  logitPooling,
  mergeUpdateHistories,
  noisyOrFuse,
  oddsFormUpdate,
  oddsOf,
  priorFor,
  priorForKind,
  probabilityOf,
  roundTo,
  sigmoid,
  weightedCorroborationBoost,
  witnessConflict,
} from "@co-think/surfaces";
import type { ConfidenceUpdate } from "@co-think/surfaces";

describe("numeric primitives", () => {
  it("clamps, rounds, and converts between odds and probability", () => {
    expect(clamp01(-1)).toBe(0);
    expect(clamp01(2)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);
    expect(roundTo(0.123456, 3)).toBe(0.123);
    expect(probabilityOf(oddsOf(0.25))).toBeCloseTo(0.25, 6);
    expect(probabilityOf(-1)).toBe(0);
    expect(oddsOf(1)).toBe(1 / CONFIDENCE_EPS);
    expect(blend(0.8, 0.2, 0.75)).toBeCloseTo(0.65, 6);
    expect(blend(0.8, 0.2, 5)).toBe(0.8);
  });

  it("round-trips logit and sigmoid, bounded away from the poles", () => {
    expect(sigmoid(logit(0.3))).toBeCloseTo(0.3, 6);
    expect(logit(0)).toBeCloseTo(logit(CONFIDENCE_EPS), 6);
    expect(logit(1)).toBeCloseTo(logit(1 - CONFIDENCE_EPS), 6);
    expect(sigmoid(-2)).toBeLessThan(0.5);
  });
});

describe("source priors", () => {
  it("ranks sources by trust and blends kind priors", () => {
    expect(priorFor("user-said")).toBe(0.9);
    expect(priorFor("inference")).toBe(0.4);
    expect(priorFor("calendar")).toBe(0.35);
    expect(priorForKind("user-said", 0.5)).toBeCloseTo(0.62, 4);
    expect(priorForKind("user-said", undefined)).toBe(0.9);
    expect(priorForKind("message", Number.NaN)).toBe(0.75);
  });
});

describe("corroboration", () => {
  it("fuses independent evidence with a certainty cap", () => {
    expect(noisyOrFuse([0.5, 0.5])).toBeCloseTo(0.75, 6);
    expect(noisyOrFuse([])).toBe(0);
    expect(noisyOrFuse([0.99, 0.99, 0.99])).toBeLessThanOrEqual(0.995);
  });

  it("boosts with diminishing returns and no-ops on zero", () => {
    const first = corroborationBoost(0.5, 1);
    const fifth = corroborationBoost(0.5, 5);
    expect(first).toBeGreaterThan(0.5);
    expect(fifth).toBeGreaterThan(first);
    // Each extra corroboration adds less than the one before it.
    const marginalFifth = corroborationBoost(0.5, 5) - corroborationBoost(0.5, 4);
    expect(marginalFifth).toBeLessThan(first - 0.5);
    expect(corroborationBoost(0.5, 0)).toBe(0.5);
    expect(weightedCorroborationBoost(0.5, [1, 0.5])).toBe(corroborationBoost(0.5, 1.5));
  });

  it("discounts stale corroborations by half-life", () => {
    const fresh = agedCorroborationBoost(0.5, [0, 0], 30);
    const stale = agedCorroborationBoost(0.5, [120, 120], 30);
    expect(fresh).toBeGreaterThan(stale);
    expect(stale).toBeGreaterThan(0.5);
  });
});

describe("contradiction", () => {
  it("penalizes by severity with damping on repeats", () => {
    expect(contradictionPenalty(0.8, [])).toBe(0.8);
    const once = contradictionPenalty(0.8, ["high"]);
    const twice = contradictionPenalty(0.8, ["high", "high"]);
    expect(once).toBeCloseTo(0.64, 4);
    expect(twice).toBeGreaterThan(once * 0.8);
    expect(twice).toBeLessThan(once);
    expect(contradictionPenalty(0.8, ["unknown"])).toBe(contradictionPenalty(0.8, ["medium"]));
  });
});

describe("half-life decay", () => {
  it("halves above the floor and inverts exactly", () => {
    expect(decayByHalfLife(1, 30, 30, 0)).toBeCloseTo(0.5, 6);
    expect(decayByHalfLife(1, 60, 30, 0)).toBeCloseTo(0.25, 6);
    // The floor holds a memory at 0.1 no matter the age.
    expect(decayByHalfLife(1, 10_000, 30, 0.1)).toBeCloseTo(0.1, 3);
    expect(decayByHalfLife(0.8, 10, 0)).toBe(0.8);
    expect(daysUntilDecay(1, 0.5, 30, 0)).toBeCloseTo(30, 6);
    expect(daysUntilDecay(1, 0.05, 30, 0.1)).toBe(Number.POSITIVE_INFINITY);
    expect(daysUntilDecay(0.5, 0.9, 30, 0)).toBe(0);
  });

  it("blends half-lives in log space, weighted toward the slower side", () => {
    const mid = blendHalfLives(14, 180);
    expect(mid).toBeGreaterThan(14);
    expect(mid).toBeLessThan(180);
    expect(mid).toBeLessThan(97);
    expect(blendHalfLives(14, 180, 1)).toBe(14);
  });
});

describe("composite evidence", () => {
  it("applies prior, corroboration, contradiction, and decay in order", () => {
    const applied = applyEvidence({
      source: "user-said",
      kindPrior: 0.8,
      corroborationCount: 2,
      contradictionSeverities: ["low"],
      ageDays: 15,
      halfLifeDays: 120,
    });
    expect(applied.updates.map((u) => u.type)).toEqual(["prior", "corroboration", "contradiction", "decay"]);
    expect(applied.value).toBeGreaterThan(0.7);
    expect(applied.value).toBeLessThan(1);
    expect(applied.basis).toContain("2x corroboration");
    expect(applied.updates[1]!.delta).toBeGreaterThan(0);
    expect(applied.updates[2]!.delta).toBeLessThan(0);
    expect(applied.updates[3]!.delta).toBeLessThan(0);
  });

  it("merges update histories deterministically", () => {
    const a: ConfidenceUpdate[] = [
      { type: "decay", at: 5, delta: -0.1, note: "d" },
      { type: "prior", at: 5, delta: 0.5, note: "p" },
    ];
    const b: ConfidenceUpdate[] = [{ type: "corroboration", at: 5, delta: 0.1, note: "c" }];
    const merged = mergeUpdateHistories(a, b);
    expect(merged.map((u) => u.type)).toEqual(["prior", "corroboration", "decay"]);
  });
});

describe("odds-form Bayes", () => {
  it("updates and chains likelihood ratios", () => {
    expect(likelihoodRatio(0.9, 0.3)).toBeCloseTo(3, 6);
    expect(likelihoodRatio(1, 0)).toBe(1 / CONFIDENCE_EPS);
    expect(oddsFormUpdate(0.5, 3)).toBeCloseTo(0.75, 4);
    expect(oddsFormUpdate(0.5, 1)).toBeCloseTo(0.5, 4);
    expect(bayesChain(0.5, [2, 2])).toBeGreaterThan(0.5);
    expect(bayesChain(0.5, [1, 1])).toBeCloseTo(0.5, 4);
  });
});

describe("opinion pooling", () => {
  it("pools linearly and in log-odds space", () => {
    expect(linearPooling({ probabilities: [0.2, 0.4] })).toBeCloseTo(0.3, 6);
    expect(linearPooling({ probabilities: [] })).toBe(0.5);
    expect(linearPooling({ probabilities: [0.2, 0.8], weights: [1, 0] })).toBeCloseTo(0.2, 6);
    expect(logitPooling({ probabilities: [0.7, 0.7] })).toBeGreaterThan(0.7);
    expect(logitPooling({ probabilities: [] })).toBe(0.5);
    expect(logitPooling({ probabilities: [0.5, 0.5], weights: [0, 0] })).toBe(0.5);
  });

  it("measures witness conflict and effective sample size", () => {
    expect(witnessConflict([0.9, 0.1])).toBeGreaterThan(0);
    expect(witnessConflict([0.8, 0.7])).toBe(0);
    expect(witnessConflict([0.9])).toBe(0);
    expect(effectiveSampleSize([1, 1, 1, 1])).toBe(4);
    expect(effectiveSampleSize([1, 0])).toBe(1);
    expect(effectiveSampleSize([])).toBe(0);
  });
});

describe("grade helpers", () => {
  it("returns band midpoints and distances to the next grade", () => {
    expect(gradeMidpoint("A")).toBe(0.95);
    expect(gradeMidpoint("E")).toBe(0.175);
    expect(distanceToNextGrade(0.7)).toEqual({ to: "B", distance: 0.05 });
    expect(distanceToNextGrade(0.2)).toEqual({ to: "D", distance: 0.15 });
    expect(distanceToNextGrade(0.95)).toBeNull();
  });
});
