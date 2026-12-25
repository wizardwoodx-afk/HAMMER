import { describe, expect, it } from "vitest";
import { openAndMigrate, AttentionRepository, NotificationDecisionRepository } from "@co-think/storage";
import { NotificationRecorder, ReceptivityLearner, type FreshnessChecker } from "@co-think/proactivity";

const NOW = "2026-11-15T12:00:00.000Z";

function setup() {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const attention = new AttentionRepository(db);
  const decisions = new NotificationDecisionRepository(db);
  const recorder = new NotificationRecorder({ decisions, policyVersion: "policy-2026-11-15" });
  const learner = new ReceptivityLearner({ attention });
  return { db, attention, decisions, recorder, learner };
}

function checker(fresh: boolean): FreshnessChecker {
  return { isFresh: () => fresh };
}

describe("notification decision persistence", () => {
  it("records candidate, policy version, channel, reason codes, and budget", () => {
    const { recorder, decisions } = setup();
    const decision = recorder.record({
      opportunityId: "opp-1",
      channel: "inbox",
      hardRule: { verdict: "proceed", reasonCodes: ["hard-rules-clear"] },
      sourceRevisions: ["file:/w/a.md@r7"],
      expiresAt: "2026-11-22T00:00:00.000Z",
      budgetConsumed: 1,
      now: NOW,
    });
    expect(decision.policyVersion).toBe("policy-2026-11-15");
    expect(decision.decision).toBe("surface");
    const stored = decisions.latestFor("opp-1");
    expect(stored?.reasonCodes).toEqual(["hard-rules-clear"]);
    expect(stored?.sourceRevisions).toEqual(["file:/w/a.md@r7"]);
    expect(stored?.budgetConsumed).toBe(1);
    expect(stored?.deliveredAt).toBeNull();
  });

  it("maps every hard verdict onto its decision kind", () => {
    const { recorder } = setup();
    const cases: [Parameters<typeof recorder.record>[0]["hardRule"]["verdict"], string][] = [
      ["proceed", "surface"],
      ["defer", "defer"],
      ["batch", "batch"],
      ["reject", "suppress"],
      ["discard", "suppress"],
    ];
    for (const [verdict, expected] of cases) {
      const decision = recorder.record({
        opportunityId: `opp-${verdict}`,
        channel: "inbox",
        hardRule: { verdict, reasonCodes: ["x"] },
        now: NOW,
      });
      expect(decision.decision).toBe(expected);
    }
  });

  it("delivery rechecks freshness: a stale proposal never notifies", () => {
    const { recorder, decisions } = setup();
    const decision = recorder.record({
      opportunityId: "opp-1",
      channel: "notify",
      hardRule: { verdict: "proceed", reasonCodes: [] },
      sourceRevisions: ["file:/w/a.md@r7"],
      now: NOW,
    });
    const stale = recorder.deliver(decision.id, checker(false), NOW);
    expect(stale.delivered).toBe(false);
    expect(stale.fresh).toBe(false);
    expect(decisions.latestFor("opp-1")?.freshAtDelivery).toBe(false);
    expect(decisions.pendingDelivery()).toHaveLength(0);
  });

  it("a fresh proposal delivers and records the recheck", () => {
    const { recorder, decisions } = setup();
    const decision = recorder.record({
      opportunityId: "opp-1",
      channel: "notify",
      hardRule: { verdict: "proceed", reasonCodes: [] },
      now: NOW,
    });
    const result = recorder.deliver(decision.id, checker(true), NOW);
    expect(result.delivered).toBe(true);
    expect(decisions.latestFor("opp-1")?.freshAtDelivery).toBe(true);
    expect(decisions.latestFor("opp-1")?.deliveredAt).toBe(NOW);
  });

  it("suppressed decisions never enter the delivery queue", () => {
    const { recorder } = setup();
    recorder.record({
      opportunityId: "opp-1",
      channel: "inbox",
      hardRule: { verdict: "reject", reasonCodes: ["no-grant"] },
      now: NOW,
    });
    expect(recorder.pendingDelivery()).toHaveLength(0);
  });

  it("delivering an unknown decision reports failure without throwing", () => {
    const { recorder } = setup();
    expect(recorder.deliver("nope", checker(true), NOW)).toEqual({ delivered: false, fresh: false });
  });
});

describe("dismissal-reason learning", () => {
  it("records reasons and shows them in the profile", () => {
    const { learner } = setup();
    learner.recordDismissal({ goalId: "g-1", reason: "not-useful", now: NOW });
    learner.recordDismissal({ goalId: "g-1", reason: "wrong-time", now: NOW });
    const profile = learner.forGoal("g-1", NOW);
    expect(profile.counts["not-useful"]).toBe(1);
    expect(profile.counts["wrong-time"]).toBe(1);
    expect(profile.deferBiasMinutes).toBe(30);
    expect(profile.benefitMultiplier).toBeCloseTo(0.9, 5);
  });

  it("repeated not-useful discounts the benefit but never below the floor", () => {
    const { learner } = setup();
    for (let index = 0; index < 10; index += 1) {
      learner.recordDismissal({ goalId: "g-1", reason: "not-useful", now: NOW });
    }
    expect(learner.forGoal("g-1", NOW).benefitMultiplier).toBe(0.4);
  });

  it("too-frequent engages the cooldown at three dismissals", () => {
    const { learner } = setup();
    learner.recordDismissal({ goalId: "g-1", reason: "too-frequent", now: NOW });
    learner.recordDismissal({ goalId: "g-1", reason: "too-frequent", now: NOW });
    expect(learner.forGoal("g-1", NOW).cooldownEngaged).toBe(false);
    learner.recordDismissal({ goalId: "g-1", reason: "too-frequent", now: NOW });
    expect(learner.forGoal("g-1", NOW).cooldownEngaged).toBe(true);
  });

  it("an untouched goal gets a neutral profile", () => {
    const { learner } = setup();
    const profile = learner.forGoal("g-none", NOW);
    expect(profile.benefitMultiplier).toBe(1);
    expect(profile.deferBiasMinutes).toBe(0);
    expect(profile.cooldownEngaged).toBe(false);
  });

  it("the global pacing factor drops as too-frequent dominates", () => {
    const { learner } = setup();
    for (let index = 0; index < 8; index += 1) {
      learner.recordDismissal({ goalId: `g-${index}`, reason: "too-frequent", now: NOW });
    }
    learner.recordDismissal({ goalId: "g-9", reason: "not-useful", now: NOW });
    expect(learner.profile(NOW).globalPacingFactor).toBeLessThan(1);
  });

  it("the window is bounded: old dismissals stop counting", () => {
    const { learner } = setup();
    learner.recordDismissal({ goalId: "g-1", reason: "not-useful", now: "2026-09-01T00:00:00.000Z" });
    expect(learner.forGoal("g-1", NOW).counts["not-useful"]).toBe(0);
  });

  it("forget resets everything learned", () => {
    const { learner } = setup();
    learner.recordDismissal({ goalId: "g-1", reason: "not-useful", now: NOW });
    learner.forget();
    expect(learner.forGoal("g-1", NOW).benefitMultiplier).toBe(1);
  });
});
