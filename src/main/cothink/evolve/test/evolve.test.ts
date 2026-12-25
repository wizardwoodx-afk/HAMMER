import { describe, expect, it } from "vitest";
import {
  BottleneckLayer,
  EvolveEngine,
  OutcomeKind,
  ProposalStatus,
  localizationConfidence,
  summarizeQueue,
  validateOutcome,
  type Outcome,
  type OutcomeCluster,
  type Result,
  type ReviewDecision,
} from "@co-think/evolve";

const NOW = new Date(2026, 10, 19, 9, 0, 0).getTime();

function must<T>(result: Result<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

function failure(signature: string, detail: string, at = NOW): Outcome {
  return {
    at,
    subsystem: "planning",
    kind: OutcomeKind.Failure,
    detail,
    signature,
  };
}

function cluster(overrides: Partial<OutcomeCluster> = {}): OutcomeCluster {
  return {
    signature: "tool.exec.failed",
    subsystem: "planning",
    kind: OutcomeKind.Failure,
    count: 3,
    firstAt: NOW,
    lastAt: NOW,
    details: ["tool failed on the write step"],
    ...overrides,
  };
}

function repeatFailures(engine: EvolveEngine, count: number): void {
  for (let i = 0; i < count; i++) {
    must(engine.observe(failure("tool.exec.failed", "tool failed", NOW + i)));
  }
}

describe("repeat detection", () => {
  it("clusters failures by signature and leaves successes out", () => {
    const engine = new EvolveEngine();
    repeatFailures(engine, 3);
    must(engine.observe(failure("rule.denied", "denied by policy")));
    must(
      engine.observe({
        ...failure("tool.exec.failed", "ok now"),
        kind: OutcomeKind.Success,
      }),
    );
    must(
      engine.observe({
        ...failure("tool.exec.failed", "skipped"),
        kind: OutcomeKind.Skip,
      }),
    );

    expect(engine.ripeClusters()).toHaveLength(1);
    expect(engine.ripeClusters()[0].count).toBe(3);
    expect(engine.ripeClusters()[0].signature).toBe("tool.exec.failed");
    expect(engine.diagnostics()).toMatchObject({
      outcomesObserved: 6,
      clustersTracked: 2,
    });
    expect(engine.recentOutcomes()).toHaveLength(6);
  });

  it("honors the repeat threshold", () => {
    const engine = new EvolveEngine();
    repeatFailures(engine, 2);
    expect(engine.ripeClusters()).toHaveLength(0);
    repeatFailures(engine, 1);
    expect(engine.ripeClusters()).toHaveLength(1);

    const eager = new EvolveEngine(2);
    repeatFailures(eager, 2);
    expect(eager.ripeClusters()).toHaveLength(1);
    expect(new EvolveEngine(1).ripeClusters()).toHaveLength(0);
  });
});

describe("localization", () => {
  it("maps the cluster to a layer using the default rules", () => {
    const engine = new EvolveEngine();
    const tool = engine.localize(cluster());
    expect(tool.layer).toBe(BottleneckLayer.Tool);
    expect(tool.confidence).toBeCloseTo(0.75);
    expect(tool.evidence).toEqual(["tool failed on the write step"]);

    const rule = engine.localize(
      cluster({ signature: "rule.denied", details: ["denied by policy"] }),
    );
    expect(rule.layer).toBe(BottleneckLayer.Rule);

    const fallback = engine.localize(
      cluster({ signature: "misc.glitch", details: ["something odd"] }),
    );
    expect(fallback.layer).toBe(BottleneckLayer.Model);
    expect(fallback.confidence).toBeCloseTo(0.45);
  });
});

describe("single-change proposal", () => {
  it("drafts one reversible change and consumes the cluster", () => {
    const engine = new EvolveEngine();
    repeatFailures(engine, 3);
    const ripe = engine.ripeClusters()[0];

    const proposal = engine.propose(ripe, NOW);
    expect(proposal).not.toBeNull();
    expect(proposal?.status).toBe(ProposalStatus.Queued);
    expect(proposal?.reversible).toBe(true);
    expect(proposal?.layer).toBe(BottleneckLayer.Tool);
    expect(proposal?.change.kind).toBe("tool-precondition-patch");
    expect(proposal?.hypothesis).toContain('"tool.exec.failed" repeated 3x');

    expect(engine.queue()).toHaveLength(1);
    expect(engine.ripeClusters()).toHaveLength(0);
    expect(engine.diagnostics().proposalsDrafted).toBe(1);

    const plan = engine.verificationFor(proposal!.id);
    expect(plan?.sampleSize).toBe(10);
    expect(plan?.focus).toContain("tool.exec.failed");
    expect(plan?.successCriteria).toContain("10 planning cycles");
    expect(plan?.rollbackTrigger).toContain("recurrences");
  });

  it("keeps a rejected idea out of the proposal stream", () => {
    const engine = new EvolveEngine();
    repeatFailures(engine, 3);
    const first = engine.propose(engine.ripeClusters()[0], NOW);
    const decision: ReviewDecision = {
      proposalId: first!.id,
      accepted: false,
      reviewerNote: "not yet",
      at: NOW + 1,
    };
    expect(engine.runReview(NOW + 1, [decision])).toHaveLength(0);
    expect(engine.byStatus(ProposalStatus.Rejected)).toHaveLength(1);

    repeatFailures(engine, 3);
    expect(engine.ripeClusters()).toHaveLength(1);
    expect(engine.propose(engine.ripeClusters()[0], NOW + 2)).toBeNull();
    expect(engine.diagnostics().proposalsDrafted).toBe(1);
  });
});

describe("verification gate", () => {
  it("only verifies proposals that survived review", () => {
    const engine = new EvolveEngine();
    repeatFailures(engine, 3);
    const proposal = engine.propose(engine.ripeClusters()[0], NOW)!;

    expect(engine.verify(proposal.id)).toBeNull();
    expect(engine.verifiedChanges()).toHaveLength(0);

    const applied = engine.runReview(NOW + 1, [
      { proposalId: proposal.id, accepted: true, at: NOW + 1 },
    ]);
    expect(applied).toHaveLength(1);
    expect(applied[0].status).toBe(ProposalStatus.Running);

    const verified = engine.verify(proposal.id);
    expect(verified?.status).toBe(ProposalStatus.Verified);
    expect(engine.verifiedChanges()).toHaveLength(1);
    expect(engine.verifiedChanges()[0]).toMatchObject({
      layer: BottleneckLayer.Tool,
      change: { kind: "tool-precondition-patch" },
    });
    expect(engine.diagnostics().proposalsVerified).toBe(1);
  });

  it("rolls back a running proposal without deleting its history", () => {
    const engine = new EvolveEngine();
    repeatFailures(engine, 3);
    const proposal = engine.propose(engine.ripeClusters()[0], NOW)!;
    engine.runReview(NOW + 1, [
      { proposalId: proposal.id, accepted: true, at: NOW + 1 },
    ]);

    const rolled = engine.rollback(proposal.id);
    expect(rolled?.status).toBe(ProposalStatus.RolledBack);
    expect(engine.byStatus(ProposalStatus.RolledBack)).toHaveLength(1);
    expect(engine.rollback("missing" as typeof proposal.id)).toBeNull();
    expect(engine.diagnostics().proposalsRolledBack).toBe(1);
  });
});

describe("weekly review", () => {
  it("applies decisions, drains the queue, and records history", () => {
    const engine = new EvolveEngine();
    repeatFailures(engine, 3);
    const a = engine.propose(engine.ripeClusters()[0], NOW)!;
    repeatFailures(engine, 3);
    const b = engine.propose(engine.ripeClusters()[0], NOW + 1)!;
    expect(engine.queue()).toHaveLength(2);

    const applied = engine.runReview(NOW + 2, [
      { proposalId: a.id, accepted: true, at: NOW + 2 },
      { proposalId: b.id, accepted: false, at: NOW + 2 },
    ]);
    expect(applied.map((p) => p.id)).toEqual([a.id]);
    expect(engine.queue()).toHaveLength(0);
    expect(engine.diagnostics().reviewQueueDepth).toBe(0);
    expect(engine.reviewHistory()).toHaveLength(2);
    expect(engine.reviewHistory()[0].proposalId).toBe(b.id);
    expect(summarizeQueue(engine.queue())).toBe("review queue is empty");
  });
});

describe("input validation", () => {
  it("reports invalid outcomes with the workspace error code", () => {
    const bad: Outcome = {
      at: Number.NaN,
      subsystem: "planning",
      kind: OutcomeKind.Failure,
      detail: "tool failed",
      signature: "tool.exec.failed",
    };
    const invalid = validateOutcome(bad);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error.code).toBe("common/invalid-input");
    expect(
      validateOutcome({ ...bad, at: NOW, signature: "  " }).ok,
    ).toBe(false);
    expect(
      validateOutcome({ ...bad, at: NOW, kind: "nope" as Outcome["kind"] }).ok,
    ).toBe(false);

    const engine = new EvolveEngine();
    expect(engine.observe(bad).ok).toBe(false);
    expect(engine.diagnostics().outcomesObserved).toBe(0);
    expect(engine.ripeClusters()).toHaveLength(0);
    expect(validateOutcome({ ...bad, at: NOW }).ok).toBe(true);
  });

  it("clamps displayed confidence and summarizes a populated queue", () => {
    expect(localizationConfidence(1.7)).toBe(1);
    expect(localizationConfidence(-0.4)).toBe(0);
    expect(localizationConfidence(0.756)).toBe(0.76);

    const engine = new EvolveEngine();
    repeatFailures(engine, 3);
    const proposal = engine.propose(engine.ripeClusters()[0], NOW)!;
    const text = summarizeQueue(engine.queue());
    expect(text).toContain("weekly review — 1 proposal(s)");
    expect(text).toContain(proposal.hypothesis);
  });
});
