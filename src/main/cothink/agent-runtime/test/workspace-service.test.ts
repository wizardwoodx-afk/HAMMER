import { afterAll, describe, expect, it } from "vitest";
import { createTestEngine, type TestEngineHandle } from "@co-think/testkit";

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

describe("workspace service", () => {
  it("creates goals and reports them in the home overview", () => {
    const handle = engine();
    const goal = handle.engine.workspace.createGoal(
      { title: "Ship the budget", description: "Finance review", priority: 5, deadline: "2026-12-01T17:00:00.000Z" },
      NOW,
    );
    expect(goal.status).toBe("active");
    const overview = handle.engine.workspace.homeOverview(NOW);
    expect(overview.counts.activeGoals).toBe(1);
    expect(overview.goals[0]?.id).toBe(goal.id);
    expect(overview.briefing).not.toBeNull();
  });

  it("tracks commitments, claims and attention in one engine", () => {
    const handle = engine();
    const commitment = handle.engine.workspace.createCommitment(
      { title: "Send the budget", dueAt: "2026-12-02T17:00:00.000Z" },
      NOW,
    );
    const claim = handle.engine.workspace.addClaim(
      {
        statement: "Finance wants the budget by Friday",
        subject: "budget",
        trust: "user-stated",
        confidence: 1,
        source: { kind: "user", id: "user-1", label: "You", uri: null, observedAt: NOW },
      },
      NOW,
    );
    expect(claim.activated).toBe(true);
    expect(handle.engine.workspace.listClaims()).toHaveLength(1);
    expect(handle.engine.workspace.completeCommitment(commitment.id, NOW, "sent")?.status).toBe("done");
    expect(handle.engine.workspace.homeOverview(NOW).counts.openCommitments).toBe(0);
    expect(handle.engine.workspace.dailyReport(NOW, 7).commitmentsKept).toBe(1);
  });

  it("starts a playbook as a typed plan awaiting approval", async () => {
    const handle = engine();
    const started = await handle.engine.workspace.startPlaybook(
      "pb-research-brief",
      { topic: "budget totals" },
      NOW,
    );
    expect(started.run.id).toMatch(/^run-/);
    const run = handle.engine.runs.get(started.run.id);
    expect(run?.status).toBe("awaiting-plan-approval");
    const plan = handle.engine.plans.getLatest(started.run.id);
    expect(plan).not.toBeNull();
    expect(JSON.parse(plan!.planJson).steps).toHaveLength(3);
  });

  it("writes a handoff capsule for SelfImpulse", () => {
    const handle = engine();
    const capsule = handle.engine.workspace.createHandoff(
      {
        title: "Research brief",
        summary: "A cited brief is ready for review.",
        surface: "conversation",
        openQuestions: ["Should the brief be sent to the team?"],
      },
      NOW,
    );
    expect(capsule.selfimpulseMode).toBe("chat");
    expect(handle.engine.workspace.latestHandoff()?.id).toBe(capsule.id);
  });
});
