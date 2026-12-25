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

async function openTab(name: string) {
  mount(createElement(EnterpriseModule));
  const tab = await screen.findByRole("tab", { name });
  fireEvent.click(tab);
}

describe("Enterprise missions panel", () => {
  afterEach(() => {
    cleanup();
    delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  });

  it("lists durable and horizon missions and updates rows from action responses", async () => {
    const waiting = {
      missionId: "m-1",
      workflowId: "repo-scan",
      status: "waiting-approval",
      startedAt: "2026-12-14T09:00:00.000Z",
      updatedAt: "2026-12-14T09:05:00.000Z",
      steps: [
        { id: "scan", kind: "action", status: "succeeded", attempts: 1 },
        { id: "apply", kind: "approval", status: "waiting", attempts: 1 }
      ],
      pendingApproval: { stepId: "apply", title: "Apply the patch?", summary: "Two files change." },
      error: null
    };
    const running = {
      ...waiting,
      missionId: "m-2",
      workflowId: "nightly",
      status: "running",
      pendingApproval: null,
      steps: [{ id: "one", kind: "action", status: "running", attempts: 1 }]
    };
    const missionList = vi.fn(async () => [waiting, running]);
    const missionApprove = vi.fn(async () => ({
      ...waiting,
      status: "done",
      pendingApproval: null
    }));
    const missionCancel = vi.fn(async (id: string) => ({
      ...(id === "m-2" ? running : waiting),
      status: "cancelled",
      pendingApproval: null
    }));
    const missionGet = vi.fn(async () => waiting);
    const missionStartRepoScan = vi.fn(async (_root: string) => ({
      ...running,
      missionId: "scan-new",
      workflowId: "repo-scan"
    }));
    const horizonMissionList = vi.fn(async () => [
      {
        id: "h-1",
        goal: "Ship the release",
        title: "Release train",
        status: "blocked",
        steps: [{ id: "s1", title: "Build", status: "failed", lastError: "build broke" }]
      }
    ]);
    const horizonMissionCancel = vi.fn(async () => ({
      id: "h-1",
      goal: "Ship the release",
      title: "Release train",
      status: "cancelled",
      steps: []
    }));

    installBridge({
      missionList,
      missionApprove,
      missionCancel,
      missionGet,
      missionStartRepoScan,
      horizonMissionList,
      horizonMissionCancel
    });
    await openTab("Missions");

    expect(await screen.findByText("m-1")).toBeTruthy();
    expect(screen.getByText("repo-scan")).toBeTruthy();
    expect(screen.getByText("Apply the patch?")).toBeTruthy();
    expect(screen.getByText("Two files change.")).toBeTruthy();
    expect(screen.getByText("1/2 steps")).toBeTruthy();
    expect(screen.getByText("Release train")).toBeTruthy();
    expect(screen.getByText("Build: build broke")).toBeTruthy();
    expect(missionList).toHaveBeenCalledTimes(1);
    expect(horizonMissionList).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(missionApprove).toHaveBeenCalledWith({
        missionId: "m-1",
        approve: true,
        by: "operator"
      })
    );
    expect(await screen.findByText("Approval recorded.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Apply the patch?")).toBeNull());

    fireEvent.click(screen.getAllByRole("button", { name: "Cancel" })[0]);
    await waitFor(() => expect(missionCancel).toHaveBeenCalledWith("m-2"));
    expect(await screen.findByText("Mission cancelled.")).toBeTruthy();
    expect(await screen.findByText("cancelled")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Repository folder to scan"), {
      target: { value: "D:\\repo" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Start scan" }));
    await waitFor(() => expect(missionStartRepoScan).toHaveBeenCalledWith("D:\\repo"));
    expect(await screen.findByText("scan-new")).toBeTruthy();
  });

  it("reports rejected mission reads and unavailable bridge methods honestly", async () => {
    installBridge({});
    await openTab("Missions");
    expect(await screen.findByText("Durable missions are unavailable in this window.")).toBeTruthy();
    expect(screen.getByText("Horizon missions are unavailable in this window.")).toBeTruthy();
    cleanup();

    installBridge({
      missionList: async () => {
        throw new Error("missions store locked");
      }
    });
    mount(createElement(EnterpriseModule));
    fireEvent.click(await screen.findByRole("tab", { name: "Missions" }));
    expect(await screen.findByText("This could not be read: missions store locked")).toBeTruthy();
  });
});

describe("Enterprise receipts and policy panel", () => {
  afterEach(() => {
    cleanup();
    delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  });

  it("verifies the receipt chain and shows simulation verdict changes", async () => {
    const receiptVerify = vi.fn(async () => ({
      ok: true,
      signed: true,
      receipts: 9,
      problems: []
    }));
    const governanceSimulate = vi.fn(async () => ({
      recorded: 2,
      active: { allow: 2, steer: 0, deny: 0 },
      candidate: { allow: 1, steer: 0, deny: 1 },
      changed: [
        {
          actionId: "a-1",
          tool: "run_command",
          agentId: "agent-1",
          before: "allow",
          after: "deny",
          activeRule: "default-allow",
          candidateRule: "candidate-1"
        }
      ],
      unprofiled: 0,
      hardRulesKept: 4
    }));
    installBridge({
      receiptSummary: async () => ({
        intents: 5,
        results: 4,
        signed: 9,
        unsigned: 0,
        openIntents: 1,
        lastTs: "2026-12-14T10:00:00.000Z",
        keyId: "key-1"
      }),
      receiptRecent: async () => [
        {
          seq: 9,
          ts: "2026-12-14T10:00:00.000Z",
          kind: "result",
          tool: "run_command",
          action: "exec",
          actionId: "a-1",
          agentId: "agent-1",
          outcome: "success",
          signed: true
        }
      ],
      receiptVerify,
      governanceSimulate
    });
    await openTab("Receipts & policy");

    expect(await screen.findByText("key-1")).toBeTruthy();
    expect(screen.getByText("9")).toBeTruthy();
    expect(screen.getByText("run_command")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Verify chain" }));
    await waitFor(() => expect(receiptVerify).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Chain intact")).toBeTruthy();
    expect(screen.getByText(/9 receipts/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Candidate mode"), { target: { value: "plan" } });
    fireEvent.change(screen.getByLabelText("Candidate rules (JSON array, optional)"), {
      target: { value: '[{"tool":"run_command","decision":"deny","reason":"no shell"}]' }
    });
    fireEvent.click(screen.getByRole("button", { name: "Simulate" }));

    await waitFor(() =>
      expect(governanceSimulate).toHaveBeenCalledWith({
        candidateMode: "plan",
        candidateRules: [{ tool: "run_command", decision: "deny", reason: "no shell" }]
      })
    );
    expect(await screen.findByText("Recorded actions replayed")).toBeTruthy();
    expect(screen.getByText("What would change")).toBeTruthy();
    expect(screen.getByText("agent-1 · default-allow to candidate-1")).toBeTruthy();
    expect(screen.getByText("Verdicts changed")).toBeTruthy();
  });

  it("flags malformed candidate rules and missing bridge methods without inventing results", async () => {
    const governanceSimulate = vi.fn();
    installBridge({
      receiptSummary: async () => ({
        intents: 0,
        results: 0,
        signed: 0,
        unsigned: 0,
        openIntents: 0,
        lastTs: null,
        keyId: null
      }),
      receiptRecent: async () => [],
      governanceSimulate
    });
    await openTab("Receipts & policy");
    expect(await screen.findByText("No receipts recorded yet. They appear when a governed action runs.")).toBeTruthy();
    expect(screen.getByText("Chain verification is unavailable in this window.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Candidate rules (JSON array, optional)"), {
      target: { value: "not json" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Simulate" }));
    expect(await screen.findByText("Candidate rules are not valid JSON.")).toBeTruthy();
    expect(governanceSimulate).not.toHaveBeenCalled();
    expect(screen.getByText("Sensitive data inspection is unavailable in this window.")).toBeTruthy();
  });
});
