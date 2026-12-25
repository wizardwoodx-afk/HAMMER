import { describe, expect, it } from "vitest";
import {
  DEFAULT_EVOLUTION_BOUNDS,
  DIMENSION_EFFECTS,
  DIMENSION_REGISTRY,
  DIMENSION_VALIDATORS,
  EvolutionLevel,
  EvolutionLoop,
  EVOLUTION_DIMENSIONS,
  MUTATION_DRAFTERS,
  MUTATION_TEMPLATES,
  dimensionByKey,
  levelPermits,
  templatesFor,
  type EvolutionDimension,
  type EvolutionBounds,
} from "@co-think/selfevolve";

const NOW = Date.parse("2026-11-19T12:00:00.000Z");

function dim(overrides: Partial<EvolutionDimension> = {}): EvolutionDimension {
  return {
    id: "test-dim",
    name: "Test Dimension",
    description: "a dimension used by these tests",
    safeRange: { lo: 0, hi: 10 },
    current: 5,
    rateLimitPerWeek: 1,
    affects: ["attention budget"],
    assayMetric: "signals acted on per week",
    rollbackNote: "restores the prior value",
    ...overrides,
  };
}

function bounds(overrides: Partial<EvolutionBounds> = {}): EvolutionBounds {
  return { ...DEFAULT_EVOLUTION_BOUNDS, ...overrides };
}

describe("bound enforcement", () => {
  it("refuses unknown dimensions, frozen dimensions, and values outside the safe range", () => {
    const loop = new EvolutionLoop({
      dimensions: [dim(), dim({ id: "frozen", safeRange: { lo: 0, hi: 1 } })],
      bounds: bounds({ frozenDimensions: ["frozen"] }),
    });

    expect(loop.check("missing", 5, true, 0).refusals[0]).toContain("unknown dimension");
    expect(loop.check("frozen", 0, true, 0).refusals[0]).toContain("dimension is frozen");
    const outOfRange = loop.check("test-dim", 11, true, 0);
    expect(outOfRange.ok).toBe(false);
    expect(outOfRange.refusals[0]).toContain("outside the safe range");
  });

  it("refuses irreversible changes under reversible-only bounds", () => {
    const strict = new EvolutionLoop({ dimensions: [dim()] });
    const loose = new EvolutionLoop({ dimensions: [dim()], bounds: bounds({ reversibleOnly: false }) });

    expect(strict.check("test-dim", 6, false, 0).refusals).toContain(
      "irreversible changes are refused under these bounds",
    );
    expect(loose.check("test-dim", 6, false, 0).ok).toBe(true);
    expect(strict.propose("test-dim", 6, "h", "e", 7, NOW, false)).toBeNull();
    expect(loose.propose("test-dim", 6, "h", "e", 7, NOW, false)).not.toBeNull();
  });

  it("enforces the weekly change budget across all dimensions", () => {
    const loop = new EvolutionLoop({
      dimensions: [dim(), dim({ id: "other" })],
      bounds: bounds({ maxChangesPerWeek: 1 }),
    });
    const first = loop.propose("test-dim", 6, "h", "e", 7, NOW);
    expect(first).not.toBeNull();
    expect(loop.enact(first!.id)).toBe(true);
    expect(loop.propose("other", 6, "h", "e", 7, NOW)).toBeNull();
    expect(loop.check("other", 6, true, 1).refusals[0]).toContain("weekly budget");
  });

  it("proposes nothing at L0 regardless of the bounds", () => {
    const loop = new EvolutionLoop({ dimensions: [dim()], level: "L0-manual" });
    expect(loop.propose("test-dim", 6, "h", "e", 7, NOW)).toBeNull();
    expect(loop.check("test-dim", 6, true, 0).refusals[0]).toContain("at L0");
  });
});

describe("lifecycle and review", () => {
  it("enacts after review and reverts to the previous value only when reversible", () => {
    const loop = new EvolutionLoop({ dimensions: [dim()] });
    const proposal = loop.propose("test-dim", 6, "h", "e", 7, NOW);
    expect(proposal?.status).toBe("queued");
    expect(loop.enact(proposal!.id)).toBe(true);
    expect(loop.snapshot().dimensions[0]!.current).toBe(6);
    expect(loop.enact(proposal!.id)).toBe(false);

    expect(loop.revert(proposal!.id, NOW + 1)).toBe(true);
    expect(loop.snapshot().dimensions[0]!.current).toBe(5);
    expect(loop.revert(proposal!.id, NOW + 2)).toBe(false);

    const locked = new EvolutionLoop({
      dimensions: [dim()],
      bounds: bounds({ reversibleOnly: false }),
    });
    const hard = locked.propose("test-dim", 6, "h", "e", 7, NOW, false)!;
    locked.enact(hard.id);
    expect(locked.revert(hard.id, NOW)).toBe(false);
  });

  it("auto-enacts small changes at L4 and L5", () => {
    for (const level of ["L4-enact-small-auto", "L5-bounded-self-revision"] as const) {
      const loop = new EvolutionLoop({ dimensions: [dim()], level });
      const proposal = loop.propose("test-dim", 6, "h", "e", 7, NOW);
      expect(proposal?.status).toBe("enacted");
      expect(loop.snapshot().dimensions[0]!.current).toBe(6);
    }
  });

  it("builds a weekly review queue with keep, revert, and extend recommendations", () => {
    const loop = new EvolutionLoop({
      dimensions: [dim(), dim({ id: "keep-me" }), dim({ id: "revert-me" })],
      bounds: bounds({ maxChangesPerWeek: 5 }),
    });
    for (const id of ["test-dim", "keep-me", "revert-me"]) {
      const proposal = loop.propose(id, 6, "h", "e", 7, NOW);
      loop.enact(proposal!.id);
    }
    const queue = loop.reviewQueue((proposal) =>
      proposal.dimensionId === "keep-me"
        ? ["attention events improved"]
        : proposal.dimensionId === "revert-me"
          ? ["read-to-end rate got worse"]
          : [],
    );
    expect(queue.map((item) => item.recommendation)).toEqual([
      "extend-window",
      "keep",
      "revert",
    ]);
    expect(queue[2]!.reason).toContain("rollback");
  });

  it("reports diagnostics and maps every ladder rung", () => {
    const loop = new EvolutionLoop({ dimensions: [dim()], bounds: bounds({ frozenDimensions: ["x"] }) });
    expect(loop.diagnostics()).toMatchObject({
      dimensions: 1,
      frozen: 1,
      proposals: 0,
      enacted: 0,
      reverted: 0,
      rejectionRate: 0,
    });

    expect(levelPermits(EvolutionLevel.L0Manual)).toEqual({ propose: false, enact: false, autoEnact: false });
    expect(levelPermits(EvolutionLevel.L2SuggestWithRationale)).toEqual({ propose: true, enact: false, autoEnact: false });
    expect(levelPermits(EvolutionLevel.L3EnactAfterReview)).toEqual({ propose: true, enact: true, autoEnact: false });
    expect(levelPermits(EvolutionLevel.L5BoundedSelfRevision)).toEqual({ propose: true, enact: true, autoEnact: true });
  });
});

describe("representative defaults", () => {
  it("keeps a small dimension registry with working validators and explainers", () => {
    expect(EVOLUTION_DIMENSIONS).toHaveLength(3);
    expect(dimensionByKey("salience-weights")?.current).toBe(1);
    expect(dimensionByKey("missing")).toBeNull();
    expect(Object.keys(DIMENSION_REGISTRY)).toEqual([
      "salience-weights",
      "nudge-timing",
      "digest-length",
    ]);
    expect(DIMENSION_VALIDATORS["salience-weights"]!(99, "", NOW).ok).toBe(false);
    expect(DIMENSION_VALIDATORS["salience-weights"]!(1.2, "", NOW).ok).toBe(true);
    expect(DIMENSION_EFFECTS["nudge-timing"]!(10)).toContain("suggestions acted on per week");
  });

  it("keeps a small, reversible mutation set", () => {
    expect(MUTATION_TEMPLATES.every((t) => t.reversible)).toBe(true);
    expect(templatesFor("salience-weights")).toEqual(["Weight Nudge"]);
    expect(MUTATION_DRAFTERS["weight-nudge"]!(dim({ id: "salience-weights" }))).toMatchObject({
      dimensionId: "salience-weights",
      reversible: true,
    });
    expect(MUTATION_DRAFTERS["weight-nudge"]!(dim())).toBeNull();
  });
});
