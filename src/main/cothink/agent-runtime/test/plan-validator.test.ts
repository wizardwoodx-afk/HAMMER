import { describe, expect, it } from "vitest";
import { nowIso } from "@co-think/contracts";
import { validatePlan, topologicalOrder, readySteps, type PlanValidationContext } from "@co-think/agent-core";
import type { PlanDefinition } from "@co-think/contracts";

const CONTEXT: PlanValidationContext = {
  registeredToolIds: ["fs.list", "fs.read", "fs.search", "fs.create", "fs.edit"],
  grantedRoots: ["/tmp/granted"],
  appLimits: { maxToolCalls: 1000, maxModelCalls: 1000, maxWallTimeSeconds: 86_400 },
  maxSteps: 20,
};

function plan(overrides: Partial<PlanDefinition> = {}, steps?: PlanDefinition["steps"]): PlanDefinition {
  return {
    schemaVersion: 2,
    goal: "test goal",
    assumptions: [],
    questionsForUser: [],
    workspaceScopes: ["/tmp/granted"],
    steps: steps ?? [
      {
        id: "survey",
        title: "Survey",
        objective: "look around",
        dependsOn: [],
        optional: false,
        allowedTools: ["fs.list"],
        expectedOutputs: ["listing"],
        verification: ["listing exists"],
        risk: "read",
      },
    ],
    completionCriteria: [{ kind: "human-review", prompt: "does it look right?" }],
    limits: { maxToolCalls: 10, maxModelCalls: 10, maxWallTimeSeconds: 600 },
    ...overrides,
  };
}

describe("plan validation (CW-009)", () => {
  it("accepts a well-formed plan", () => {
    const result = validatePlan(plan(), CONTEXT);
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("rejects duplicate step ids", () => {
    const steps = plan().steps;
    const duplicated = [steps[0]!, { ...steps[0]! }];
    const result = validatePlan(plan({}, duplicated as never), CONTEXT);
    expect(result.issues.some((issue) => issue.code === "plan/duplicate-step-id")).toBe(true);
  });

  it("rejects unknown dependencies", () => {
    const result = validatePlan(plan({}, [
      { ...plan().steps[0]!, id: "a", dependsOn: ["ghost"] },
    ]), CONTEXT);
    expect(result.issues.some((issue) => issue.code === "plan/unknown-dependency")).toBe(true);
  });

  it("rejects self-dependencies and cycles", () => {
    const selfRef = [{ ...plan().steps[0]!, id: "a", dependsOn: ["a"] }];
    expect(validatePlan(plan({}, selfRef), CONTEXT).issues.some((issue) => issue.code === "plan/self-dependency")).toBe(true);

    const cycle = [
      { ...plan().steps[0]!, id: "a", dependsOn: ["b"] },
      { ...plan().steps[0]!, id: "b", dependsOn: ["a"] },
    ];
    expect(validatePlan(plan({}, cycle), CONTEXT).issues.some((issue) => issue.code === "plan/cyclic-dependency")).toBe(true);
  });

  it("rejects unregistered tools", () => {
    const result = validatePlan(plan({}, [
      { ...plan().steps[0]!, allowedTools: ["shell.execute", "fs.list"] },
    ]), CONTEXT);
    expect(result.issues.some((issue) => issue.code === "plan/unknown-tool")).toBe(true);
  });

  it("rejects scopes outside grants", () => {
    const result = validatePlan(plan({ workspaceScopes: ["/not/granted", "/tmp/granted"] }), CONTEXT);
    expect(result.issues.some((issue) => issue.code === "plan/scope-outside-grants")).toBe(true);
  });

  it("rejects budgets exceeding app limits", () => {
    const result = validatePlan(plan({ limits: { maxToolCalls: 99_999, maxModelCalls: 10, maxWallTimeSeconds: 600 } }), CONTEXT);
    expect(result.issues.some((issue) => issue.code === "plan/invalid-budget")).toBe(true);
  });

  it("flags destructive steps", () => {
    const result = validatePlan(plan({}, [
      { ...plan().steps[0]!, risk: "destructive" },
    ]), CONTEXT);
    expect(result.issues.some((issue) => issue.code === "plan/destructive-step")).toBe(true);
  });
});

describe("topological order and readiness", () => {
  it("orders dependencies before dependents", () => {
    const steps = [
      { ...plan().steps[0]!, id: "c", dependsOn: ["b"] },
      { ...plan().steps[0]!, id: "a", dependsOn: [] },
      { ...plan().steps[0]!, id: "b", dependsOn: ["a"] },
    ];
    const { order, remaining } = topologicalOrder(steps);
    expect(remaining).toEqual([]);
    expect(order.indexOf("a")).toBeLessThan(order.indexOf("b"));
    expect(order.indexOf("b")).toBeLessThan(order.indexOf("c"));
  });

  it("readiness requires mandatory parents verified", () => {
    const steps = [
      { ...plan().steps[0]!, id: "first", dependsOn: [] },
      { ...plan().steps[0]!, id: "second", dependsOn: ["first"] },
      { ...plan().steps[0]!, id: "third", dependsOn: ["second"], optional: false },
    ];
    const testPlan = plan({}, steps);
    const statusOf = (id: string) => (id === "first" ? ("verified" as const) : ("planned" as const));
    const ready = readySteps(testPlan, statusOf);
    expect(ready).toEqual(["second"]);
    expect(ready).not.toContain("third");
  });

  it("optional failed parents do not block dependents", () => {
    const steps = [
      { ...plan().steps[0]!, id: "opt", dependsOn: [], optional: true },
      { ...plan().steps[0]!, id: "main", dependsOn: ["opt"] },
    ];
    const testPlan = plan({}, steps);
    const ready = readySteps(testPlan, (id) => (id === "opt" ? "failed" : "planned"));
    expect(ready).toEqual(["main"]);
  });
});

describe("fake plan generation acceptance", () => {
  it("the fake adapter's heuristic plan passes validation", async () => {
    const { FakeAdapter } = await import("@co-think/providers");
    const adapter = new FakeAdapter();
    const manifest = {
      runId: "run-1",
      stepId: null,
      items: [],
      totalTokenEstimate: 0,
      builtAt: nowIso(),
      tokenBudget: 1000,
      compactedFromSeq: null,
    };
    const proposal = await adapter.plan(
      {
        goal: "Summarize the notes in the workspace",
        manifest,
        toolCatalog: [
          { id: "fs.list", title: "List", purpose: "list", risk: "read", inputShape: "{}", supportsDryRun: false },
          { id: "fs.read", title: "Read", purpose: "read", risk: "read", inputShape: "{}", supportsDryRun: false },
          { id: "fs.search", title: "Search", purpose: "search", risk: "read", inputShape: "{}", supportsDryRun: false },
          { id: "fs.create", title: "Create", purpose: "create", risk: "reversible-write", inputShape: "{}", supportsDryRun: true },
        ],
        budget: { maxToolCalls: 60, maxModelCalls: 40, maxWallTimeSeconds: 900 },
        workspaceScopes: ["/tmp/granted"],
        schemaDescription: "",
      },
      { runId: "run-1", purpose: "plan", signal: new AbortController().signal, maxOutputTokens: 1000 },
      {
        provider: "fake",
        model: "fake",
        apiKeyRef: null,
        baseUrl: null,
        temperature: 0,
        maxOutputTokens: 1000,
        timeoutMs: 1000,
        maxRetries: 0,
        dataPolicy: { sendFileContents: true, redactionLevel: "standard" },
      },
    );
    const result = validatePlan(
      {
        schemaVersion: 2,
        goal: proposal.plan.goal,
        assumptions: [...proposal.plan.assumptions],
        questionsForUser: [...proposal.plan.questionsForUser],
        workspaceScopes: [...proposal.plan.workspaceScopes],
        steps: proposal.plan.steps.map((step) => ({ ...step, dependsOn: [...step.dependsOn], allowedTools: [...step.allowedTools], expectedOutputs: [...step.expectedOutputs], verification: [...step.verification] })),
        completionCriteria: proposal.plan.completionCriteria.map((criterion) => ({ kind: "human-review" as const, prompt: criterion.slice(0, 2000) })),
        limits: { ...proposal.plan.limits },
      },
      CONTEXT,
    );
    expect(result.valid).toBe(true);
  });
});
