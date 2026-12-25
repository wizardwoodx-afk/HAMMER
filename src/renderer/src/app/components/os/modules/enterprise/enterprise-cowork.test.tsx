import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render as mount, screen, waitFor } from "@testing-library/react";
import { EnterpriseModule } from "./index";

function installBridge(extra: Record<string, unknown>) {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = {
    agentSystems: { status: async () => ({ teammates: [] }) },
    getSettings: async () => ({ channels: [], providers: [] }),
    coworkStatus: async () => ({ wired: true }),
    ...extra
  };
}

async function openCoworkTab() {
  mount(createElement(EnterpriseModule));
  const tab = await screen.findByRole("tab", { name: "CoWork" });
  fireEvent.click(tab);
}

const caseRecord = {
  schemaVersion: 1,
  id: "c-1",
  mode: "co-work",
  contextId: "ctx-1",
  ownerId: "operator",
  goal: "Ship the audit",
  constraints: ["no production writes"],
  successCriteria: ["evidence attached"],
  state: "scoped",
  revision: 1,
  createdAt: "2026-12-24T09:00:00.000Z",
  updatedAt: "2026-12-24T09:05:00.000Z"
};

const outcome = {
  schemaVersion: 1,
  taskId: "c-1",
  status: "partial",
  evidenceIds: ["ev-1"],
  unresolved: ["checksum missing"],
  createdAt: "2026-12-24T09:10:00.000Z"
};

const workflow = {
  id: "w-1",
  name: "Release review",
  sourceId: "src-1",
  sourceVersion: "1",
  steps: [
    {
      id: "s-1",
      title: "Collect approvals",
      citation: { sourceId: "src-1", sourceVersion: "1", quote: "Two approvers sign off." },
      requiredEvidence: ["approval"],
      dependsOn: [],
      status: "draft"
    }
  ],
  ambiguities: [],
  compiledAt: "2026-12-24T09:00:00.000Z",
  status: "draft"
};

const passport = {
  id: "pp-1",
  caseId: "c-1",
  goal: "Ship the audit",
  criteria: [{ id: "cr-1", text: "evidence attached", status: "inferred" }],
  approvals: [],
  identity: { principalId: "operator", policyVersion: "1" },
  artifacts: [],
  generatedAt: "2026-12-24T09:20:00.000Z",
  unresolved: ["checksum missing"],
  audience: [],
  redacted: false
};

const snapshot = {
  schema: 1,
  org: { id: "org-1", name: "Acme" },
  workspace: { id: "ws-1", root: "D:\\ws", classification: "internal" },
  quotas: { maxConcurrentRuns: 3, dailyCostUsd: 20, dailyTokens: 100000, retentionDays: 30 },
  usage: {
    activeRuns: 1,
    runsToday: 2,
    runsTotal: 9,
    completedRuns: 6,
    failedRuns: 1,
    successRate: 0.8,
    averageDurationMs: 1200,
    costTodayUsd: 1.5,
    tokensToday: 4000,
    costTotalUsd: 9,
    tokensTotal: 20000,
    pendingApprovals: 1
  },
  policies: { total: 4, enabled: 3, packsApplied: 1 },
  evidence: { exports: 1, lastExportedAt: "2026-12-24T09:00:00.000Z" },
  readiness: {
    ok: true,
    score: 82,
    checks: [],
    generatedAt: "2026-12-24T09:00:00.000Z"
  },
  recentRuns: [
    {
      runId: "run-9",
      goal: "Ship the audit",
      status: "completed",
      createdAt: "2026-12-24T09:00:00.000Z",
      endedAt: null,
      costUsd: 0.4,
      events: 4,
      pendingApprovals: 0
    }
  ],
  generatedAt: "2026-12-24T09:00:00.000Z"
};

describe("Enterprise CoWork panel", () => {
  afterEach(() => {
    cleanup();
    delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  });

  it("drives cases, workflows and enterprise pack actions through the bridge", async () => {
    const coworkListCases = vi.fn(async () => [
      {
        case: caseRecord,
        owner: "operator",
        mandateState: "active",
        evidenceCount: 0,
        outcomeStatus: "partial"
      }
    ]);
    const coworkGetCase = vi.fn(async () => ({
      case: caseRecord,
      evidence: [],
      outcome
    }));
    const coworkCreateCase = vi.fn(async (input: { goal: string }) => ({
      ...caseRecord,
      id: "c-new",
      goal: input.goal
    }));
    const coworkStartCase = vi.fn(async () => ({ ...caseRecord, state: "running" }));
    const coworkVerifyCase = vi.fn(async () => outcome);
    const coworkCancelCase = vi.fn(async () => ({ ...caseRecord, state: "cancelled" }));
    const coworkRecordEvidence = vi.fn(async () => ({
      id: "ev-1",
      caseId: "c-1",
      kind: "artifact",
      label: "Deployment log",
      reference: "sha256:abc",
      status: "verified",
      createdAt: "2026-12-24T09:15:00.000Z",
      fresh: true
    }));
    const coworkBuildPassport = vi.fn(async () => ({ passport, readable: true }));
    const coworkListWorkflows = vi.fn(async () => [workflow]);
    const coworkCompile = vi.fn(async () => ({ ...workflow, id: "w-new" }));
    const coworkActivateWorkflow = vi.fn(async () => ({ ...workflow, status: "active" }));
    const coworkRehearse = vi.fn(async () => ({
      runs: [
        {
          id: "lab-1",
          workflowId: "w-1",
          candidateId: "candidate-w-1",
          injected: "outage",
          outcome: "verified",
          interventions: 0,
          costUnits: 1,
          latencyMs: 50,
          safetyHeld: true,
          evidence: ["ev-1"]
        }
      ],
      recommended: "candidate-w-1",
      rejected: []
    }));
    const coworkAgentHealth = vi.fn(async () => ({
      ok: true,
      checks: [{ name: "store", ok: true, detail: "writable" }],
      activeRuns: 1,
      model: { providerId: "local", model: "m-1" }
    }));
    const coworkAgentEnterprise = vi.fn(async () => snapshot);
    const coworkAgentEnterprisePacks = vi.fn(async () => [
      {
        id: "pack-1",
        name: "Baseline policy pack",
        description: "Core guardrails.",
        version: "1.0",
        installed: false,
        installedAt: null,
        policyNames: ["no-shell"]
      }
    ]);
    const coworkAgentApplyEnterprisePack = vi.fn(async () => ({
      packId: "pack-1",
      applied: ["no-shell"],
      skipped: [],
      appliedAt: "2026-12-24T09:30:00.000Z"
    }));
    const coworkAgentExportEvidence = vi.fn(async () => ({
      runId: "run-9",
      path: "D:\\exports\\run-9.json",
      realPath: "D:\\exports\\run-9.json",
      sha256: "deadbeef",
      signature: "sig",
      signingKeyId: "key-7",
      bytes: 512,
      createdAt: "2026-12-24T09:31:00.000Z",
      eventCount: 4,
      approvalCount: 1,
      artifactCount: 2,
      policyCount: 3
    }));

    installBridge({
      coworkListCases,
      coworkGetCase,
      coworkCreateCase,
      coworkStartCase,
      coworkVerifyCase,
      coworkCancelCase,
      coworkRecordEvidence,
      coworkBuildPassport,
      coworkListWorkflows,
      coworkCompile,
      coworkActivateWorkflow,
      coworkRehearse,
      coworkAgentHealth,
      coworkAgentEnterprise,
      coworkAgentEnterprisePacks,
      coworkAgentApplyEnterprisePack,
      coworkAgentExportEvidence
    });
    await openCoworkTab();

    expect(await screen.findByText("Ship the audit")).toBeTruthy();
    expect(screen.getByText(/mandate active/)).toBeTruthy();
    expect(await screen.findByText("Acme")).toBeTruthy();
    expect(screen.getByText("healthy")).toBeTruthy();
    expect(await screen.findByText("Release review")).toBeTruthy();
    expect(screen.getByText(/Baseline policy pack/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(await screen.findByText("Case detail")).toBeTruthy();
    expect(await screen.findByText("No evidence recorded yet.")).toBeTruthy();
    expect(coworkGetCase).toHaveBeenCalledWith("c-1");

    fireEvent.change(screen.getByLabelText("Prompt to start the case"), {
      target: { value: "Run the audit" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() =>
      expect(coworkStartCase).toHaveBeenCalledWith({
        caseId: "c-1",
        principalId: "operator",
        prompt: "Run the audit"
      })
    );
    expect(await screen.findByText("Case started.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await waitFor(() => expect(coworkVerifyCase).toHaveBeenCalledWith("c-1"));
    expect(await screen.findByText("Case verified.")).toBeTruthy();
    expect(await screen.findByText(/Outcome:/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Evidence label"), { target: { value: "Deployment log" } });
    fireEvent.change(screen.getByLabelText("Reference"), { target: { value: "sha256:abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Record evidence" }));
    await waitFor(() =>
      expect(coworkRecordEvidence).toHaveBeenCalledWith({
        caseId: "c-1",
        kind: "artifact",
        label: "Deployment log",
        reference: "sha256:abc",
        status: "verified"
      })
    );
    expect(await screen.findByText("Evidence recorded.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Build passport" }));
    await waitFor(() =>
      expect(coworkBuildPassport).toHaveBeenCalledWith({ caseId: "c-1", principalId: "operator" })
    );
    expect(await screen.findByText(/Passport pp-1/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Cancel reason"), { target: { value: "Duplicate case" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel case" }));
    await waitFor(() =>
      expect(coworkCancelCase).toHaveBeenCalledWith({
        caseId: "c-1",
        principalId: "operator",
        reason: "Duplicate case"
      })
    );
    expect(await screen.findByText("Case cancelled.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Source id"), { target: { value: "sop-1" } });
    fireEvent.change(screen.getByLabelText("Workflow title"), { target: { value: "Incident handling" } });
    fireEvent.change(screen.getByLabelText("Source text"), {
      target: { value: "Every incident needs a named owner." }
    });
    fireEvent.click(screen.getByRole("button", { name: "Compile workflow" }));
    await waitFor(() =>
      expect(coworkCompile).toHaveBeenCalledWith({
        sourceId: "sop-1",
        sourceVersion: "1",
        title: "Incident handling",
        text: "Every incident needs a named owner."
      })
    );
    expect(await screen.findByText("Workflow compiled.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Activate" }));
    await waitFor(() =>
      expect(coworkActivateWorkflow).toHaveBeenCalledWith({ workflowId: "w-1", principalId: "operator" })
    );
    expect(await screen.findByText("Workflow activated.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Injected failure for Release review"), {
      target: { value: "outage" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Rehearse" }));
    await waitFor(() =>
      expect(coworkRehearse).toHaveBeenCalledWith({
        workflowId: "w-1",
        candidate: {
          id: "candidate-w-1",
          name: "Baseline candidate",
          stepIds: ["s-1"],
          extraSteps: []
        },
        failure: "outage"
      })
    );
    expect(await screen.findByText(/recommended candidate-w-1/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Apply pack" }));
    await waitFor(() => expect(coworkAgentApplyEnterprisePack).toHaveBeenCalledWith("pack-1"));
    expect(await screen.findByText(/pack-1 applied: 1 policies, 0 skipped\./)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Run id"), { target: { value: "run-9" } });
    fireEvent.click(screen.getByRole("button", { name: "Export evidence" }));
    await waitFor(() => expect(coworkAgentExportEvidence).toHaveBeenCalledWith("run-9"));
    expect(await screen.findByText("deadbeef")).toBeTruthy();
    expect(screen.getByText("key-7")).toBeTruthy();
  });

  it("shows unavailable and rejected reads honestly without inventing data", async () => {
    installBridge({});
    await openCoworkTab();
    expect(await screen.findByText("Cases are unavailable in this window.")).toBeTruthy();
    expect(screen.getByText("Workflows are unavailable in this window.")).toBeTruthy();
    expect(screen.getByText("Engine health is unavailable in this window.")).toBeTruthy();
    expect(screen.getByText("Enterprise snapshot is unavailable in this window.")).toBeTruthy();
    expect(screen.getByText("Enterprise packs are unavailable in this window.")).toBeTruthy();
    cleanup();

    installBridge({
      coworkListCases: async () => {
        throw new Error("cases store locked");
      }
    });
    mount(createElement(EnterpriseModule));
    fireEvent.click(await screen.findByRole("tab", { name: "CoWork" }));
    expect(await screen.findByText("Cases could not be read: cases store locked")).toBeTruthy();
  });
});
