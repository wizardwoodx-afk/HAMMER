import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HarmoniaDecisionsPanel } from "./harmonia-decisions";
import { PromeyBriefPanel } from "./promey-brief";
import { WorkOpportunitiesPanel } from "./work-opportunities";
import type { WorkDiscoveryCard } from "./work-opportunities";

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

function setBridge(bridge: Record<string, unknown>): void {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = bridge;
}

const card: WorkDiscoveryCard = {
  id: "card-1",
  title: "Complete Todo: src/app.ts",
  summary: "Discovered pending item in src/app.ts",
  urgency: "medium",
  cognitiveBandwidth: "Steady Execution",
  evidence: ["src/app.ts:3: // TODO finish"],
  suggestedPlan: ["Review src/app.ts around line 3"],
  workspacePath: "D:/project",
  status: "pending",
  createdAt: "2026-12-25T08:00:00.000Z",
};

describe("WorkOpportunitiesPanel", () => {
  it("approves a card through the bridge and refreshes the list", async () => {
    const list = vi.fn().mockResolvedValueOnce([card]).mockResolvedValueOnce([]);
    const decide = vi.fn().mockResolvedValue({ ...card, status: "approved" });
    setBridge({ workDiscoveryList: list, workDiscoveryDecide: decide, workDiscoveryScan: vi.fn() });

    render(<WorkOpportunitiesPanel />);

    expect(await screen.findByText("Complete Todo: src/app.ts")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve Complete Todo: src/app.ts" }));

    await waitFor(() => expect(decide).toHaveBeenCalledWith("card-1", "approved"));
    expect(await screen.findByText(/No pending opportunities/)).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenLastCalledWith("pending");
  });

  it("dismisses a card through the bridge", async () => {
    const list = vi.fn().mockResolvedValueOnce([card]).mockResolvedValueOnce([]);
    const decide = vi.fn().mockResolvedValue({ ...card, status: "dismissed" });
    setBridge({ workDiscoveryList: list, workDiscoveryDecide: decide, workDiscoveryScan: vi.fn() });

    render(<WorkOpportunitiesPanel />);

    fireEvent.click(await screen.findByRole("button", { name: "Dismiss Complete Todo: src/app.ts" }));
    await waitFor(() => expect(decide).toHaveBeenCalledWith("card-1", "dismissed"));
  });

  it("says the bridge is unavailable instead of showing sample cards", () => {
    setBridge({});
    render(<WorkOpportunitiesPanel />);
    expect(screen.getByText(/work opportunities cannot be read/)).toBeTruthy();
  });
});

const harmoniaCard = {
  cardId: "hcard-1",
  agentId: "agent-7",
  agentName: "Researcher",
  title: "Stage the patch",
  summary: "The fix is ready for review.",
  kind: "patch" as const,
  suggestedAction: "Apply the patch",
  status: "pending" as const,
  timestamp: "2026-12-25T08:00:00.000Z",
};

describe("HarmoniaDecisionsPanel", () => {
  it("accepts a card with an optional comment and refreshes", async () => {
    const list = vi.fn().mockResolvedValueOnce([harmoniaCard]).mockResolvedValueOnce([]);
    const decide = vi
      .fn()
      .mockResolvedValue({ ...harmoniaCard, status: "accepted" });
    setBridge({ harmoniaList: list, harmoniaDecide: decide, harmoniaCreate: vi.fn() });

    render(<HarmoniaDecisionsPanel />);

    expect(await screen.findByText("Stage the patch")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Comment/), { target: { value: "looks good" } });
    fireEvent.click(screen.getByRole("button", { name: "Accept Stage the patch" }));

    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith({
        cardId: "hcard-1",
        decision: "accept",
        comment: "looks good",
      }),
    );
    expect(await screen.findByText(/No decisions are waiting/)).toBeTruthy();
    expect(list).toHaveBeenLastCalledWith("pending");
  });

  it("rejects a card without a comment and omits the field", async () => {
    const list = vi.fn().mockResolvedValueOnce([harmoniaCard]).mockResolvedValueOnce([]);
    const decide = vi.fn().mockResolvedValue({ ...harmoniaCard, status: "rejected" });
    setBridge({ harmoniaList: list, harmoniaDecide: decide, harmoniaCreate: vi.fn() });

    render(<HarmoniaDecisionsPanel />);

    fireEvent.click(await screen.findByRole("button", { name: "Reject Stage the patch" }));
    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith({ cardId: "hcard-1", decision: "reject" }),
    );
  });

  it("says the bridge is unavailable instead of showing sample cards", () => {
    setBridge({});
    render(<HarmoniaDecisionsPanel />);
    expect(screen.getByText(/decision cards cannot be read/)).toBeTruthy();
  });
});

const briefStatus = {
  ready: true,
  triage: { totalItemsCount: 0, pendingActionCount: 0, criticalCount: 0, resolvedCount: 0 },
  approvals: {
    totalRequestsCount: 0,
    pendingCount: 0,
    allowedOnceCount: 0,
    alwaysAllowedCount: 0,
    refusedCount: 0,
  },
  privacy: { vaultStoredTokens: 0, totalLeaksPrevented: 0 },
  protocol: { activeSessionsCount: 0, totalDeltasEmitted: 0, activeWidgetsCount: 0 },
  latestBrief: null,
};

const ingestedItem = {
  id: "triage-1",
  source: "git" as const,
  title: "Review the open pull request",
  content: "Two files changed and need a look.",
  urgency: "high" as const,
  category: "review_needed" as const,
  status: "action_required" as const,
  receivedAt: "2026-12-25T08:00:00.000Z",
};

describe("PromeyBriefPanel", () => {
  it("ingests a triage item through the bridge and refreshes the list", async () => {
    const listTriage = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([ingestedItem]);
    const ingestTriage = vi.fn().mockResolvedValue(ingestedItem);
    setBridge({
      promeyStatus: vi.fn().mockResolvedValue(briefStatus),
      promeyGenerateBrief: vi.fn(),
      promeyListTriage: listTriage,
      promeyResolveTriage: vi.fn(),
      promeyListApprovals: vi.fn().mockResolvedValue([]),
      promeySubmitApproval: vi.fn(),
      promeyIngestTriage: ingestTriage,
    });

    render(<PromeyBriefPanel />);

    fireEvent.click(await screen.findByRole("button", { name: "Add item" }));
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Review the open pull request" },
    });
    fireEvent.change(screen.getByLabelText("Details"), {
      target: { value: "Two files changed and need a look." },
    });
    fireEvent.change(screen.getByLabelText("Source"), { target: { value: "git" } });
    fireEvent.change(screen.getByLabelText("Urgency"), { target: { value: "high" } });
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "review_needed" } });
    fireEvent.click(screen.getByRole("button", { name: "Add triage item" }));

    await waitFor(() =>
      expect(ingestTriage).toHaveBeenCalledWith({
        source: "git",
        title: "Review the open pull request",
        content: "Two files changed and need a look.",
        urgency: "high",
        category: "review_needed",
      }),
    );
    expect(await screen.findByText("Review the open pull request")).toBeTruthy();
    expect(listTriage).toHaveBeenCalledTimes(2);
  });

  it("reports an ingest failure without dropping the triage list", async () => {
    const ingestTriage = vi.fn().mockRejectedValue(new Error("the triage stream refused"));
    setBridge({
      promeyStatus: vi.fn().mockResolvedValue(briefStatus),
      promeyGenerateBrief: vi.fn(),
      promeyListTriage: vi.fn().mockResolvedValue([]),
      promeyResolveTriage: vi.fn(),
      promeyListApprovals: vi.fn().mockResolvedValue([]),
      promeySubmitApproval: vi.fn(),
      promeyIngestTriage: ingestTriage,
    });

    render(<PromeyBriefPanel />);

    fireEvent.click(await screen.findByRole("button", { name: "Add item" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Follow up" } });
    fireEvent.change(screen.getByLabelText("Details"), { target: { value: "Check the reply" } });
    fireEvent.click(screen.getByRole("button", { name: "Add triage item" }));

    expect(await screen.findByText("the triage stream refused")).toBeTruthy();
    expect(screen.getByText(/triage stream is empty/)).toBeTruthy();
  });

  it("says the bridge is unavailable instead of showing sample triage", () => {
    setBridge({});
    render(<PromeyBriefPanel />);
    expect(screen.getByText(/desktop bridge is unavailable here/)).toBeTruthy();
  });
});
