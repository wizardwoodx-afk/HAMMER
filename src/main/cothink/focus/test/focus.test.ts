import { describe, expect, it } from "vitest";
import {
  AttentionEventKind,
  DEFAULT_FOCUS_RULES,
  DEFAULT_GUARDIAN_OPTIONS,
  FocusGuardian,
  FocusPriority,
  INTERVENTION_LADDER,
  priorityFromWeight,
  validateFocusGoal,
  type AttentionEvent,
  type DriftReport,
  type FocusGoal,
  type FocusGoalId,
} from "@co-think/focus";

const NOW = Date.parse("2026-11-19T12:00:00.000Z");
const MINUTE = 60_000;

function goal(id: string, focusWeight: number, overrides: Partial<FocusGoal> = {}): FocusGoal {
  return {
    id: id as FocusGoalId,
    title: id,
    createdAt: NOW - 10 * 86_400_000,
    progress: 0.5,
    focusWeight,
    archived: false,
    milestones: [],
    ...overrides,
  };
}

function event(
  at: number,
  kind: (typeof AttentionEventKind)[keyof typeof AttentionEventKind],
  minutes: number,
  goalId?: FocusGoalId,
  productive = true,
): AttentionEvent {
  return { at, kind, minutes, goalId, productive, label: kind };
}

function report(overrides: Partial<DriftReport> = {}): DriftReport {
  return {
    driftScore: 0.5,
    contextSwitchesLastHour: 0,
    distractionMinutesLastHour: 0,
    starvingGoals: [],
    overfedGoals: [],
    verdict: "drifting",
    ...overrides,
  };
}

describe("goal tracking", () => {
  it("accepts a valid goal and returns a typed error for an invalid one", () => {
    const guardian = new FocusGuardian();
    expect(guardian.trackGoal(goal("ship", 0.6)).ok).toBe(true);

    const bad = guardian.trackGoal(goal("bad", 1.4));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe("common/invalid-input");
    expect(guardian.activeGoals().map((entry) => entry.id)).toEqual(["ship" as FocusGoalId]);
  });

  it("validates weights through the shared helper", () => {
    expect(validateFocusGoal(goal("empty", -0.1)).ok).toBe(false);
    expect(validateFocusGoal(goal("empty", Number.NaN)).ok).toBe(false);
    expect(validateFocusGoal(goal("fine", 0)).ok).toBe(true);
  });

  it("sorts active goals by focus weight and drops archived ones", () => {
    const guardian = new FocusGuardian();
    guardian.trackGoal(goal("low", 0.2));
    guardian.trackGoal(goal("high", 0.7));
    guardian.trackGoal(goal("gone", 0.9, { archived: true }));
    expect(guardian.activeGoals().map((entry) => entry.id)).toEqual([
      "high" as FocusGoalId,
      "low" as FocusGoalId,
    ]);
  });

  it("maps focus weights onto the priority ladder", () => {
    expect(priorityFromWeight(0.7)).toBe(FocusPriority.Critical);
    expect(priorityFromWeight(0.45)).toBe(FocusPriority.High);
    expect(priorityFromWeight(0.25)).toBe(FocusPriority.Medium);
    expect(priorityFromWeight(0.1)).toBe(FocusPriority.Low);
    expect(priorityFromWeight(0)).toBe(FocusPriority.Background);
  });
});

describe("drift detection", () => {
  it("reports an aligned day when the hour is productive", () => {
    const guardian = new FocusGuardian();
    guardian.trackGoal(goal("ship", 0.6));
    guardian.observe(event(NOW - 50 * MINUTE, AttentionEventKind.DeepWork, 50, "ship" as FocusGoalId));
    const result = guardian.report(NOW);
    expect(result.verdict).toBe("aligned");
    expect(result.driftScore).toBeLessThanOrEqual(0.45);
    expect(guardian.observationCount).toBe(1);
  });

  it("classifies a switch and distraction spike as a storm", () => {
    const guardian = new FocusGuardian();
    for (let i = 0; i < DEFAULT_GUARDIAN_OPTIONS.stormSwitchThreshold; i++) {
      guardian.observe(event(NOW - i * MINUTE, AttentionEventKind.ContextSwitch, 1, undefined, false));
    }
    guardian.observe(event(NOW - 2 * MINUTE, AttentionEventKind.Distraction, 30, undefined, false));
    const result = guardian.report(NOW);
    expect(result.verdict).toBe("storm");
    expect(result.contextSwitchesLastHour).toBe(8);
    expect(result.distractionMinutesLastHour).toBe(30);
  });

  it("flags a drifting hour below storm pressure", () => {
    const guardian = new FocusGuardian();
    for (let i = 0; i < 5; i++) {
      guardian.observe(event(NOW - i * MINUTE, AttentionEventKind.ContextSwitch, 1, undefined, false));
    }
    guardian.observe(event(NOW - MINUTE, AttentionEventKind.Distraction, 15, undefined, false));
    expect(guardian.report(NOW).verdict).toBe("drifting");
  });

  it("separates starving goals from overfed ones", () => {
    const guardian = new FocusGuardian();
    const wanted = goal("wanted", 0.6);
    const greedy = goal("greedy", 0.4);
    guardian.trackGoal(wanted);
    guardian.trackGoal(greedy);
    guardian.observe(event(NOW - 30 * MINUTE, AttentionEventKind.DeepWork, 60, greedy.id));
    const result = guardian.report(NOW);
    expect(result.starvingGoals.map((entry) => entry.goal.id)).toEqual([wanted.id]);
    expect(result.overfedGoals.map((entry) => entry.goal.id)).toEqual([greedy.id]);
    expect(result.overfedGoals[0].surplus).toBeGreaterThan(0);
  });
});

describe("intervention ladder", () => {
  it("stays silent when alignment is reported", () => {
    const guardian = new FocusGuardian();
    expect(guardian.considerIntervention(report({ verdict: "aligned" }), NOW)).toBeNull();
    expect(guardian.recentInterventions()).toHaveLength(0);
  });

  it("escalates from nudge to suggestion to guardrail", () => {
    const guardian = new FocusGuardian();
    const nudge = guardian.considerIntervention(report({ driftScore: 0.5 }), NOW);
    const suggestion = guardian.considerIntervention(report({ driftScore: 0.7 }), NOW + MINUTE);
    const guardrail = guardian.considerIntervention(report({ verdict: "storm", driftScore: 0.9 }), NOW + 2 * MINUTE);

    expect([nudge?.level, suggestion?.level, guardrail?.level]).toEqual([2, 3, 4]);
    expect(nudge?.suggestion).toBe("acknowledge");
    expect(suggestion?.suggestion).toBe("park_distractions");
    expect(guardrail?.suggestion).toBe("start_guardrail_block:25");
    expect(guardrail?.message).toContain("Distraction storm");
    expect(INTERVENTION_LADDER[4]).toBe("guardrail");
  });

  it("raises the level when a starved goal is involved", () => {
    const guardian = new FocusGuardian();
    const starved = goal("wanted", 0.6);
    const intervention = guardian.considerIntervention(
      report({
        driftScore: 0.55,
        starvingGoals: [{ goal: starved, deficit: 0.4 }],
      }),
      NOW,
    );
    expect(intervention?.level).toBe(3);
    expect(intervention?.goalId).toBe(starved.id);
    expect(intervention?.message).toContain("wanted");
  });

  it("suppresses repeat interventions inside the cooldown window", () => {
    const guardian = new FocusGuardian();
    const starved = goal("wanted", 0.6);
    const input = report({
      driftScore: 0.55,
      starvingGoals: [{ goal: starved, deficit: 0.4 }],
    });
    expect(guardian.considerIntervention(input, NOW)).not.toBeNull();
    expect(guardian.considerIntervention(input, NOW + 10 * MINUTE)).toBeNull();
    expect(
      guardian.considerIntervention(input, NOW + 21 * MINUTE),
    ).not.toBeNull();
    expect(guardian.recentInterventions(1)).toHaveLength(1);
  });
});

describe("ledger and ranking", () => {
  it("computes a daily focus ledger with wanted minutes", () => {
    const guardian = new FocusGuardian();
    const a = goal("a", 0.75);
    const b = goal("b", 0.25);
    guardian.trackGoal(a);
    guardian.trackGoal(b);
    guardian.observe(event(NOW + MINUTE, AttentionEventKind.DeepWork, 30, a.id));
    guardian.observe(event(NOW + 2 * MINUTE, AttentionEventKind.ShallowWork, 10, b.id));
    const ledger = guardian.focusLedger(NOW);
    expect(ledger.find((entry) => entry.goal.id === a.id)?.minutes).toBe(30);
    expect(ledger.find((entry) => entry.goal.id === b.id)?.wanted).toBe(10);
  });

  it("ranks goals by unmet weighted attention", () => {
    const guardian = new FocusGuardian();
    const a = goal("a", 0.8, { progress: 0.1 });
    const b = goal("b", 0.2, { progress: 0.9 });
    guardian.trackGoal(a);
    guardian.trackGoal(b);
    guardian.observe(event(NOW - MINUTE, AttentionEventKind.DeepWork, 20, b.id));
    const ranking = guardian.attentionRanking(NOW);
    expect(ranking[0].goal.id).toBe(a.id);
    expect(ranking[0].urgency).toBeGreaterThan(ranking[1].urgency);
  });
});

describe("default rules", () => {
  it("escalates a rule by score and respects its cooldown", () => {
    const rule = DEFAULT_FOCUS_RULES[0];
    const context = {
      primary: 30,
      secondary: 0,
      minutesSinceLastFire: 100,
      inFocusBlock: false,
      spoonsAvailable: 8,
    };
    const first = rule.evaluate(context, NOW);
    expect(first.fired).toBe(true);
    expect(first.level).toBe(4);
    const immediate = rule.evaluate(context, NOW + MINUTE);
    expect(immediate.fired).toBe(false);
    expect(rule.fireCount).toBe(1);
  });

  it("softens a rule inside a focus block and keeps it under its cap", () => {
    const rule = DEFAULT_FOCUS_RULES[2];
    const evaluation = rule.evaluate(
      {
        primary: 30,
        secondary: 0,
        minutesSinceLastFire: 100,
        inFocusBlock: true,
        spoonsAvailable: 8,
      },
      NOW,
    );
    expect(evaluation.level).toBe(3);
    expect(evaluation.level).toBeLessThanOrEqual(rule.maxLevel);
  });
});
