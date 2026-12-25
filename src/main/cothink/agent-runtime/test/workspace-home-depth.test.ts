import { afterAll, describe, expect, it } from "vitest";
import { createTestEngine, type TestEngineHandle } from "@co-think/testkit";
import { DriftSignalRepository, OpportunityRepository } from "@co-think/storage";
import { workspaceId, type DriftSignal, type Opportunity } from "@co-think/contracts";

const NOW = new Date().toISOString();
const handles: TestEngineHandle[] = [];

afterAll(() => {
  for (const handle of handles) {
    handle.close();
  }
});

function engine() {
  const handle = createTestEngine();
  handles.push(handle);
  return handle;
}

function driftSignal(commitmentId: string, overrides: Partial<DriftSignal> = {}): DriftSignal {
  return {
    id: workspaceId("drift"),
    commitmentId,
    kind: "deadline-moved",
    severity: "warn",
    detail: "The due date moved two days later than the commitment states.",
    suggestedNextStep: "Confirm the new date with finance.",
    evidenceRefs: ["calendar:evt-9"],
    detectedAt: NOW,
    acknowledgedAt: null,
    ...overrides,
  };
}

function opportunity(overrides: Partial<Opportunity> = {}): Opportunity {
  return {
    id: workspaceId("opp"),
    goalId: null,
    title: "Standalone suggestion",
    summary: "A sourced suggestion awaiting a decision.",
    nextStep: "Do the thing",
    expectedBenefit: "Saves an hour",
    missingInformation: [],
    sourceRefs: [{ kind: "user", id: "user-1", label: "You", uri: null, observedAt: NOW }],
    sourceEventIds: [],
    score: 0.7,
    confidence: 0.7,
    status: "new",
    expiresAt: new Date(Date.parse(NOW) + 86_400_000).toISOString(),
    createdAt: NOW,
    decidedAt: null,
    decisionReason: null,
    snoozedUntil: null,
    ...overrides,
  };
}

describe("home overview depth", () => {
  it("includes drift signals, recent claims, notification decisions and their counts", () => {
    const handle = engine();
    const commitment = handle.engine.workspace.createCommitment(
      { title: "Send the budget", dueAt: "2026-12-02T17:00:00.000Z" },
      NOW,
    );
    const signals = new DriftSignalRepository(handle.engine.db);
    signals.add(driftSignal(commitment.id));
    signals.add(driftSignal(commitment.id, { kind: "overdue", severity: "high" }));
    handle.engine.workspace.addClaim(
      {
        statement: "Finance wants the budget by Friday",
        subject: "budget",
        trust: "user-stated",
        confidence: 1,
        source: { kind: "user", id: "user-1", label: "You", uri: null, observedAt: NOW },
      },
      NOW,
    );

    const overview = handle.engine.workspace.homeOverview(NOW);
    expect(overview.driftSignals).toHaveLength(2);
    expect(overview.counts.openDriftSignals).toBe(2);
    expect(overview.recentClaims).toHaveLength(1);
    expect(overview.recentClaims[0]?.statement).toContain("Finance wants");
    expect(overview.counts.knowledgeItems).toBe(1);
    expect(overview.notificationDecisions).toEqual([]);
  });

  it("acknowledging a drift signal removes it from the open list without touching the commitment", () => {
    const handle = engine();
    const commitment = handle.engine.workspace.createCommitment(
      { title: "Send the budget", dueAt: "2026-12-02T17:00:00.000Z" },
      NOW,
    );
    const signals = new DriftSignalRepository(handle.engine.db);
    const signal = driftSignal(commitment.id);
    signals.add(signal);

    expect(handle.engine.workspace.acknowledgeDrift(signal.id, NOW)).toBe(true);
    const overview = handle.engine.workspace.homeOverview(NOW);
    expect(overview.driftSignals).toHaveLength(0);
    expect(overview.counts.openDriftSignals).toBe(0);
    expect(handle.engine.workspace.listCommitments("open")).toHaveLength(1);
  });

  it("a dismissal with a reason feeds the receptivity profile", () => {
    const handle = engine();
    const goal = handle.engine.workspace.createGoal(
      { title: "Ship the budget", description: "", priority: 5, deadline: null },
      NOW,
    );
    const opportunities = new OpportunityRepository(handle.engine.db);
    const created = opportunity({ goalId: goal.id, title: "Draft the summary" });
    expect(opportunities.createIfNew(created)).toBe(true);

    expect(
      handle.engine.workspace.decideOpportunity(created.id, "dismissed", NOW, "wrong-time"),
    ).not.toBeNull();

    const profile = handle.engine.workspace.receptivityProfile(NOW);
    const learned = profile.goals.find((entry) => entry.goalId === goal.id);
    expect(learned?.counts["wrong-time"]).toBe(1);
    expect(learned?.deferBiasMinutes).toBe(30);
  });

  it("a dismissal without a known reason lands in 'other'", () => {
    const handle = engine();
    const opportunities = new OpportunityRepository(handle.engine.db);
    const created = opportunity();
    expect(opportunities.createIfNew(created)).toBe(true);

    handle.engine.workspace.decideOpportunity(created.id, "dismissed", NOW, "some free text");
    const profile = handle.engine.workspace.receptivityProfile(NOW);
    const learned = profile.goals.find((entry) => entry.goalId === "none");
    expect(learned?.counts["other"]).toBe(1);
  });

  it("the attention policy round-trips through the workspace service", () => {
    const handle = engine();
    const original = handle.engine.workspace.attentionPolicy();
    expect(original.rateBudgetPerHour).toBe(60);

    handle.engine.workspace.setAttentionPolicy({ ...original, rateBudgetPerHour: 25, minScore: 0.7 });
    const updated = handle.engine.workspace.attentionPolicy();
    expect(updated.rateBudgetPerHour).toBe(25);
    expect(updated.minScore).toBe(0.7);
    expect(updated.windowMinutes).toBe(original.windowMinutes);
  });

  it("forgetLearning clears the receptivity profile", () => {
    const handle = engine();
    const opportunities = new OpportunityRepository(handle.engine.db);
    const created = opportunity({ title: "Another suggestion" });
    expect(opportunities.createIfNew(created)).toBe(true);
    handle.engine.workspace.decideOpportunity(created.id, "dismissed", NOW, "too-frequent");
    expect(handle.engine.workspace.receptivityProfile(NOW).goals.length).toBeGreaterThan(0);

    handle.engine.workspace.forgetLearning();
    expect(handle.engine.workspace.receptivityProfile(NOW).goals).toHaveLength(0);
    expect(handle.engine.workspace.receptivityProfile(NOW).globalPacingFactor).toBe(1);
  });
});
