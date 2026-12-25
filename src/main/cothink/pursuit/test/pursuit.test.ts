import { describe, expect, it } from "vitest";
import {
  BASELINE_POLICIES,
  BlastRadius,
  DailyPractice,
  PURSUIT_ARCHETYPES,
  PursuitEngine,
  StallGrade,
  StallKind,
  StallReason,
  aggregateScore,
  backplanFromDeadline,
  detectStalls,
  distanceGrade,
  normalizeReading,
  planClimb,
  worstStallGrade,
  type DistanceScore,
  type PursuitCampaign,
  type WorldInput,
} from "@co-think/pursuit";

const NOW = Date.parse("2026-11-19T12:00:00.000Z");
const DAY = 86_400_000;

function score(at: number, value: number): DistanceScore {
  return { at, score: value, grade: distanceGrade(value) };
}

function campaign(overrides: Partial<PursuitCampaign> = {}): PursuitCampaign {
  return {
    id: "c1",
    goal: { title: "Practice", statement: "keep the practice alive" },
    archetypeKey: "daily-practice",
    policyKey: "steady-sprint",
    status: "active",
    startedAt: NOW - 10 * DAY,
    phaseId: "phase.protect",
    phaseEnteredAt: NOW - 10 * DAY,
    stabilityTicks: 0,
    milestones: [],
    readingHistory: [],
    scoreHistory: [],
    log: [],
    landedSteps: [],
    stepOutcomes: [],
    energyLedger: [],
    activeStalls: [],
    ticks: 0,
    stepsLanded: 0,
    ...overrides,
  };
}

function world(at: number, spoons: number, reachable = true): WorldInput {
  return { at, availableSpoons: spoons, userReachable: reachable, deadlinePressure: 0, worldEvents: [] };
}

function observations(practiceDays: number, deepSessions: number, at: number) {
  return [
    { metricId: "metric.practice_days", at, value: practiceDays },
    { metricId: "metric.deep_sessions", at, value: deepSessions },
  ];
}

function engine(): PursuitEngine {
  return new PursuitEngine({
    registries: { archetypes: PURSUIT_ARCHETYPES, policies: BASELINE_POLICIES },
  });
}

describe("distance measurement", () => {
  it("grades a 0..100 score into four bands", () => {
    expect(distanceGrade(95)).toBe("at-ideal");
    expect(distanceGrade(75)).toBe("near");
    expect(distanceGrade(50)).toBe("closing");
    expect(distanceGrade(10)).toBe("far");
  });

  it("normalizes counter, checklist and range metrics differently", () => {
    const counter = DailyPractice.metrics[1]!;
    expect(normalizeReading(counter, { metricId: counter.id, at: NOW, value: 20 })).toBe(0.5);

    const checklist = {
      ...counter, id: "checklist", family: "checklist" as const,
      checklist: ["a", "b", "c", "d"], target: 4,
    };
    expect(normalizeReading(checklist, {
      metricId: "checklist", at: NOW, value: 0, doneItems: ["a", "b"],
    })).toBe(0.5);

    const range = {
      ...counter, id: "range", family: "range" as const,
      baseline: 6, target: 8, band: { lo: 6, hi: 8 },
    };
    expect(normalizeReading(range, { metricId: "range", at: NOW, value: 7 })).toBe(1);
    expect(normalizeReading(range, { metricId: "range", at: NOW, value: 6 })).toBe(0.5);
  });

  it("weights each metric when aggregating a score", () => {
    const readings = { "metric.practice_days": 0.8, "metric.deep_sessions": 0.4 };
    expect(aggregateScore(DailyPractice.metrics, readings)).toBe(62.6);
  });
});

describe("stall detection", () => {
  it("flags a plateau when recent readings stay flat", () => {
    const history = [50, 50.2, 49.9, 50.1, 50].map((v, i) => score(NOW + i * DAY, v));
    const signals = detectStalls(history, DailyPractice.phases[0]!.stallThresholds, NOW + 5 * DAY);
    expect(signals.some((s) => s.kind === StallKind.Plateau)).toBe(true);
  });

  it("treats a sustained drop as a reversal, the worst grade", () => {
    const history = [80, 78, 76, 70, 60].map((v, i) => score(NOW + i * DAY, v));
    const signals = detectStalls(history, DailyPractice.phases[0]!.stallThresholds, NOW + 5 * DAY);
    const regression = signals.find((s) => s.kind === StallKind.Regression);
    expect(regression?.grade).toBe(StallGrade.Reversed);
    expect(worstStallGrade(signals)).toBe(StallGrade.Reversed);
  });

  it("flags back-and-forth movement as oscillation", () => {
    const history = [50, 55, 50, 55, 50, 55, 50, 55].map((v, i) => score(NOW + i * DAY, v));
    const signals = detectStalls(history, DailyPractice.phases[0]!.stallThresholds, NOW + 8 * DAY);
    expect(signals.some((s) => s.kind === StallKind.Oscillation)).toBe(true);
  });
});

describe("climb planning", () => {
  it("never drops the spoon budget to zero when energy is exhausted", () => {
    const stalled = campaign({
      activeStalls: [{
        kind: StallKind.Regression, grade: StallGrade.Reversed, reason: StallReason.Drop,
        evidence: "dropped 20 points", firstAt: NOW - DAY, lastAt: NOW,
      }],
    });
    const plan = planClimb(stalled, DailyPractice, BASELINE_POLICIES["steady-sprint"]!, world(NOW, 0), 1);
    expect(plan.spoonBudget).toBe(1);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]!.spoonCost).toBe(1);
    expect(plan.reasons.some((r) => r.includes("never zero"))).toBe(true);
  });

  it("shrinks a heavy step to fit a tight battery instead of skipping it", () => {
    const heavyOnly = {
      ...DailyPractice,
      climbMenu: [{
        id: "step.heavy",
        title: "Heavy step",
        detail: "A step that can shrink.",
        spoonCost: 3,
        blastRadius: BlastRadius.ReadOnly,
        requiresPrompt: false,
        phases: ["phase.protect"],
        expectedDelta: {},
        prerequisites: [],
        reversible: true,
        shrinkable: true,
        tags: [],
      }],
    };
    const plan = planClimb(campaign(), heavyOnly, BASELINE_POLICIES["steady-sprint"]!, world(NOW, 2), 1);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]!.shrunk).toBe(true);
    expect(plan.steps[0]!.spoonCost).toBe(2);
  });

  it("holds back steps whose blast radius is over the ceiling", () => {
    const stalled = campaign({
      archetypeKey: "savings-target",
      phaseId: "phase.ramp",
      activeStalls: [{
        kind: StallKind.Regression, grade: StallGrade.Reversed, reason: StallReason.Drop,
        evidence: "dropped", firstAt: NOW - DAY, lastAt: NOW,
      }],
    });
    const plan = planClimb(stalled, PURSUIT_ARCHETYPES["savings-target"]!, BASELINE_POLICIES["recovery-mode"]!, world(NOW, 5), 1);
    expect(plan.skipped.some((s) => s.stepId === "step.auto_deposit" && s.reason.includes("blast"))).toBe(true);
    expect(plan.steps.some((s) => s.step.id === "step.balance_log")).toBe(true);
  });
});

describe("engine loop", () => {
  it("senses, scores, and emits actions on a tick", () => {
    const e = engine();
    e.register("p1", "daily-practice", { title: "Practice", statement: "keep it alive" }, NOW);
    const started = e.start("p1", NOW + 1);
    expect(started?.status).toBe("active");

    const report = e.tick("p1", world(NOW + DAY, 5), observations(100, 20, NOW + DAY));
    expect(report?.tick.score).toBe(50);
    expect(report?.tick.grade).toBe("closing");
    expect(report?.actions.some((a) => a.kind === "plan-step")).toBe(true);
    expect(e.campaign("p1")?.scoreHistory).toHaveLength(1);
    expect(e.stats().totalTicks).toBe(1);
  });

  it("summarizes movement while the user was away", () => {
    const e = engine();
    e.register("a", "daily-practice", { title: "Climber", statement: "climbs" }, NOW);
    e.register("b", "daily-practice", { title: "Holder", statement: "holds" }, NOW);
    e.start("a", NOW + 1);
    e.start("b", NOW + 1);

    e.tick("a", world(NOW + DAY, 5), observations(100, 20, NOW + DAY));
    e.tick("a", world(NOW + 2 * DAY, 5), observations(160, 32, NOW + 2 * DAY));
    e.tick("b", world(NOW + DAY, 5), observations(100, 20, NOW + DAY));
    e.tick("b", world(NOW + 2 * DAY, 5), observations(100, 20, NOW + 2 * DAY));

    const summary = e.awaySince(NOW + DAY, NOW + 3 * DAY);
    expect(summary.notes.find((n) => n.campaignId === "a")?.moved).toBe("climbed 30 points to 80");
    expect(summary.notes.find((n) => n.campaignId === "b")?.moved).toBe("held roughly flat");
    expect(summary.headline).toBe("1 of 2 campaign(s) climbed while you were away");
  });

  it("freezes and restores whole state, with a stable resume token", () => {
    const e = engine();
    e.register("p1", "daily-practice", { title: "Practice", statement: "keep it alive" }, NOW);
    e.start("p1", NOW + 1);
    e.tick("p1", world(NOW + DAY, 5), observations(100, 20, NOW + DAY));

    const bridge = e.freeze(NOW + DAY);
    expect(bridge.resumeToken).toBe(e.freeze(NOW + DAY).resumeToken);
    e.pause("p1", NOW + 2 * DAY, "break");
    expect(e.campaign("p1")?.status).toBe("paused");

    e.restore(bridge.state);
    expect(e.campaign("p1")?.status).toBe("active");
    expect(e.campaign("p1")?.ticks).toBe(1);
    expect(e.snapshot().tickCounter).toBe(bridge.state.tickCounter);
  });

  it("reasons backward from a deadline into checkpoints", () => {
    const plan = backplanFromDeadline(NOW + 2 * DAY, NOW, 50, 100);
    expect(plan?.verdict).toBe("infeasible");
    expect(plan?.checkpoints).toHaveLength(3);
    expect(plan?.checkpoints[1]?.shouldBeAt).toBe(75);
    expect(backplanFromDeadline(undefined, NOW, 50, 100)).toBeNull();
  });
});
