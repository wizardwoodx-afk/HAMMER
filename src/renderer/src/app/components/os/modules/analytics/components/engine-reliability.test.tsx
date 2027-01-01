import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  EngineEvalRunView,
  EngineKnowledgeHitView,
  EngineMissionProgressView,
  EngineOpsReportView,
  EngineReliabilityHealthView,
  EngineWorkflowListView,
} from "@shared/types";
import { EngineReliabilitySection } from "./engine-reliability";

type WindowWithBridge = { selfimpulse?: unknown };
const win = window as unknown as WindowWithBridge;

const evalRuns: EngineEvalRunView[] = [
  {
    runId: "eval-run-7",
    name: "Nightly regression",
    avgScore: 0.84,
    passCount: 42,
    total: 50,
    createdAt: new Date().toISOString(),
  },
];

const health: EngineReliabilityHealthView = {
  queues: {
    critical: { depth: 3, maxDepth: 10, utilization: 0.3 },
    default: { depth: 0, maxDepth: 25, utilization: 0 },
  },
  deadLetters: { pending: 1, resolved: 4, discarded: 0, oldestPendingAgeMs: 90_000 },
  recentWatchdogCount: 2,
};

const ops: EngineOpsReportView = {
  generatedAt: new Date().toISOString(),
  overall: "pass",
  summary: { pass: 5, warn: 0, fail: 0 },
  sections: [{ name: "engine boot", status: "ok" }],
};

const workflows: EngineWorkflowListView = {
  definitions: [
    {
      id: "def-1",
      slug: "release-check",
      version: 2,
      name: "Release check",
      description: "Checks the release",
      isActive: true,
      entry: "start",
      stepCount: 3,
      createdAt: Date.now(),
    },
  ],
  runs: [
    {
      id: "run-1",
      defSlug: "release-check",
      defVersion: 2,
      status: "running",
      currentStepId: "build",
      startedAt: Date.now(),
      finishedAt: null,
    },
  ],
};

const knowledgeHits: EngineKnowledgeHitView[] = [
  {
    chunkId: "chunk-1",
    documentId: "doc-runbook",
    documentTitle: "Deployment runbook",
    seq: 2,
    score: 0.912,
    lexicalScore: 0.8,
    vectorScore: 0.95,
    matchedTerms: ["deploy", "rollback"],
  },
];

const mission: EngineMissionProgressView = {
  missionId: "mission_abc-123",
  status: "active",
  progress: 60,
  taskCounts: { succeeded: 3, running: 1, blocked: 1 },
  blockedCount: 1,
  overdueCount: 0,
  riskFlags: ["overdue_critical"],
  etaDays: 2.5,
  generatedAt: new Date().toISOString(),
};

function mockBridge(overrides: Record<string, unknown> = {}) {
  win.selfimpulse = {
    engineEvaluationRuns: vi.fn().mockResolvedValue({ ok: true, value: evalRuns }),
    engineReliabilityHealth: vi.fn().mockResolvedValue(health),
    engineOpsReport: vi.fn().mockResolvedValue(ops),
    engineWorkflowList: vi.fn().mockResolvedValue({ ok: true, value: workflows }),
    engineKnowledgeSearch: vi.fn().mockResolvedValue({ ok: true, value: knowledgeHits }),
    engineMissionProgress: vi.fn().mockResolvedValue({ ok: true, value: mission }),
    ...overrides,
  };
  return win.selfimpulse as Record<string, ReturnType<typeof vi.fn>>;
}

afterEach(() => {
  cleanup();
  delete win.selfimpulse;
});

describe("EngineReliabilitySection", () => {
  it("renders eval history, reliability health, ops report, and workflows", async () => {
    mockBridge();
    render(<EngineReliabilitySection />);

    await screen.findByText("Nightly regression");
    expect(screen.getByText("eval-run-7")).toBeTruthy();
    expect(screen.getByText("84%")).toBeTruthy();
    expect(screen.getByText("42/50 passed")).toBeTruthy();

    expect(screen.getByText("critical")).toBeTruthy();
    expect(screen.getByText("3 / 10")).toBeTruthy();
    expect(screen.getByText("1 pending")).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
    expect(screen.getByText("2m")).toBeTruthy();
    expect(screen.getByText("2 recent")).toBeTruthy();

    expect(screen.getAllByText("Passing").length).toBeGreaterThan(0);
    expect(screen.getByText("engine boot")).toBeTruthy();
    expect(screen.getByText("ok")).toBeTruthy();

    expect(screen.getByText("Release check")).toBeTruthy();
    expect(screen.getByText(/release-check v2 · 3 steps/)).toBeTruthy();
    expect(screen.getByText("active")).toBeTruthy();
    expect(screen.getByText(/step build/)).toBeTruthy();
    expect(screen.getByText("running")).toBeTruthy();

    expect(win.selfimpulse).toBeDefined();
    expect(
      (win.selfimpulse as { engineEvaluationRuns: ReturnType<typeof vi.fn> }).engineEvaluationRuns,
    ).toHaveBeenCalledWith({ limit: 20 });
  });

  it("shows an honest unavailable state when the bridge lacks engine analytics", async () => {
    win.selfimpulse = {
      engineEvaluationRuns: undefined,
      engineReliabilityHealth: undefined,
      engineOpsReport: undefined,
      engineWorkflowList: undefined,
    };
    render(<EngineReliabilitySection />);

    expect(
      await screen.findByText("Engine evals and reliability aren't available in this build."),
    ).toBeTruthy();
  });

  it("shows the error from a failed engine read and retries", async () => {
    const bridge = mockBridge({
      engineEvaluationRuns: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, error: { code: "engine_offline", message: "engine offline" } })
        .mockResolvedValue({ ok: true, value: evalRuns }),
    });
    render(<EngineReliabilitySection />);

    expect(await screen.findByText("engine offline")).toBeTruthy();
    expect(screen.queryByText("Nightly regression")).toBeNull();

    const retry = screen.getAllByRole("button", { name: /retry/i })[0]!;
    fireEvent.click(retry);

    await screen.findByText("Nightly regression");
    await waitFor(() => expect(bridge.engineEvaluationRuns).toHaveBeenCalledTimes(2));
  });

  it("searches knowledge with the entered workspace and query, and shows the hits", async () => {
    const bridge = mockBridge();
    render(<EngineReliabilitySection />);

    await screen.findByText("Nightly regression");
    expect(screen.getByText("Knowledge search")).toBeTruthy();
    expect(screen.getByText("Enter a workspace and query to search indexed knowledge.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Workspace id"), { target: { value: " workspace-1 " } });
    fireEvent.change(screen.getByLabelText("Search query"), { target: { value: " deploy " } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(await screen.findByText("Deployment runbook")).toBeTruthy();
    expect(screen.getByText(/doc-runbook · chunk 2/)).toBeTruthy();
    expect(screen.getByText("score 0.912")).toBeTruthy();
    expect(screen.getByText("matched: deploy, rollback")).toBeTruthy();
    expect(screen.getByText("1 hit")).toBeTruthy();
    expect(bridge.engineKnowledgeSearch).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      query: "deploy",
      limit: 10,
    });
  });

  it("shows an honest validation message when knowledge fields are blank", async () => {
    const bridge = mockBridge();
    render(<EngineReliabilitySection />);

    await screen.findByText("Nightly regression");
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(await screen.findByText("Enter a workspace id and a query.")).toBeTruthy();
    expect(bridge.engineKnowledgeSearch).not.toHaveBeenCalled();
  });

  it("shows the empty and error states for knowledge search", async () => {
    const bridge = mockBridge({
      engineKnowledgeSearch: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, value: [] })
        .mockResolvedValueOnce({ ok: false, error: { code: "no_index", message: "knowledge index unavailable" } })
        .mockResolvedValueOnce({ ok: true, value: knowledgeHits }),
    });
    render(<EngineReliabilitySection />);

    await screen.findByText("Nightly regression");
    fireEvent.change(screen.getByLabelText("Workspace id"), { target: { value: "workspace-1" } });
    fireEvent.change(screen.getByLabelText("Search query"), { target: { value: "deploy" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("No knowledge hits for this query.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("knowledge index unavailable")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Deployment runbook")).toBeTruthy();
    expect(bridge.engineKnowledgeSearch).toHaveBeenCalledTimes(3);
  });

  it("looks up mission progress and renders counts, risk flags, and errors", async () => {
    const bridge = mockBridge({
      engineMissionProgress: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, value: mission })
        .mockResolvedValueOnce({ ok: false, error: { code: "not_found", message: "mission not found" } }),
    });
    render(<EngineReliabilitySection />);

    await screen.findByText("Nightly regression");
    fireEvent.change(screen.getByLabelText("Mission id"), { target: { value: "mission_abc-123" } });
    fireEvent.click(screen.getByRole("button", { name: "Look up" }));

    expect(await screen.findByText("60%")).toBeTruthy();
    expect(screen.getByText("mission_abc-123")).toBeTruthy();
    expect(screen.getAllByText("active").length).toBeGreaterThan(0);
    expect(screen.getByText("2.5 days")).toBeTruthy();
    expect(screen.getByText("overdue_critical")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getAllByText("running").length).toBeGreaterThan(0);
    expect(bridge.engineMissionProgress).toHaveBeenCalledWith({ missionId: "mission_abc-123" });

    fireEvent.click(screen.getByRole("button", { name: "Look up" }));
    expect(await screen.findByText("mission not found")).toBeTruthy();
  });

  it("shows unavailable states when the bridge lacks the lookup calls", async () => {
    mockBridge({ engineKnowledgeSearch: undefined, engineMissionProgress: undefined });
    render(<EngineReliabilitySection />);

    await screen.findByText("Nightly regression");
    expect(
      screen.getAllByText("Knowledge search isn't available in this build.").length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText("Mission progress isn't available in this build.").length,
    ).toBeGreaterThan(0);
  });
});
