import { describe, expect, it } from "vitest";
import {
  GoalSchema,
  OpportunitySchema,
  CommitmentSchema,
  RunRecordSchema,
  AttentionPolicySchema,
} from "@co-think/contracts";
import {
  openAndMigrate,
  AttentionRepository,
  BriefingRepository,
  CommitmentRepository,
  GoalRepository,
  OpportunityRepository,
  RunRepository,
} from "@co-think/storage";
import { BriefingComposer, OperationalReportBuilder } from "@co-think/reporting";

const NOW = "2026-11-15T12:00:00.000Z";

function setup() {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const goals = new GoalRepository(db);
  const opportunities = new OpportunityRepository(db);
  const commitments = new CommitmentRepository(db);
  const runs = new RunRepository(db);
  const briefings = new BriefingRepository(db);
  const attention = new AttentionRepository(db);
  const composer = new BriefingComposer({ goals, opportunities, commitments, runs, briefings });
  return { db, goals, opportunities, commitments, runs, briefings, attention, composer };
}

const goal = GoalSchema.parse({
  id: "goal-1",
  title: "Ship the budget",
  description: "Finance needs it",
  priority: 5,
  progress: 40,
  deadline: "2026-11-17T17:00:00.000Z",
  createdAt: NOW,
  updatedAt: NOW,
  lastTouchedAt: NOW,
});

const opportunity = OpportunitySchema.parse({
  id: "opp-1",
  goalId: "goal-1",
  title: "Budget workbook changed",
  summary: "New totals arrived",
  nextStep: "Check the totals",
  expectedBenefit: "Avoid sending stale numbers",
  sourceRefs: [{ kind: "file", id: "/w/budget.xlsx", label: "budget.xlsx" }],
  score: 0.82,
  confidence: 0.8,
  expiresAt: "2026-11-22T12:00:00.000Z",
  createdAt: NOW,
});

const commitment = CommitmentSchema.parse({
  id: "com-1",
  title: "Send budget to finance",
  dueAt: "2026-11-16T17:00:00.000Z",
  source: "user",
  createdAt: NOW,
  updatedAt: NOW,
});

describe("briefing composer", () => {
  it("composes and persists a sourced briefing", () => {
    const { goals, opportunities, commitments, briefings, composer } = setup();
    goals.create(goal);
    opportunities.createIfNew(opportunity);
    commitments.create(commitment);
    const briefing = composer.generate(NOW);
    expect(briefing.headline).toContain("commitment");
    expect(briefing.sections.map((section) => section.id)).toEqual(["focus", "commitments", "opportunities"]);
    const focus = briefing.sections.find((section) => section.id === "focus");
    expect(focus?.items[0]?.refId).toBe("goal-1");
    expect(briefings.latest()?.id).toBe(briefing.id);
  });

  it("returns a calm headline when nothing is pending", () => {
    const { composer } = setup();
    const briefing = composer.generate(NOW);
    expect(briefing.headline).toContain("clear desk");
    expect(briefing.sections).toHaveLength(0);
  });
});

describe("operational report", () => {
  it("counts stored runs, actions, approvals and commitments", () => {
    const { db, runs, commitments, attention } = setup();
    runs.create(
      RunRecordSchema.parse({
        id: "run-1",
        title: "Budget run",
        goal: "Ship the budget",
        status: "completed",
        createdAt: NOW,
        updatedAt: NOW,
        modelConfigRef: null,
        contractVersion: 0,
        generation: 1,
        budget: { maxToolCalls: 10, maxModelCalls: 5, maxWallTimeSeconds: 60, maxOutputBytes: 1000, maxCostMicros: null },
      }),
    );
    commitments.create(commitment);
    commitments.setStatus("com-1", "done", NOW, "sent");
    attention.record({
      id: "att-1",
      opportunityId: "opp-1",
      decision: "surface",
      reason: "clear",
      score: 0.8,
      budgetRemaining: 2,
      decidedAt: NOW,
    });
    const report = new OperationalReportBuilder(db).build({
      start: "2026-11-14T00:00:00.000Z",
      end: "2026-11-16T00:00:00.000Z",
    });
    expect(report.runsCompleted).toBe(1);
    expect(report.attentionSurfaced).toBe(1);
    expect(report.commitmentsKept).toBe(1);
    expect(report.byDay[0]?.day).toBe("2026-11-15");
  });
});
