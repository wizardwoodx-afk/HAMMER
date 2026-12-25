import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ProactiveInsight } from "@shared/types";
import { ProactiveTab } from "./proactive-tab";

vi.mock("@/lib/orbit-toast", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

function insight(overrides: Partial<ProactiveInsight>): ProactiveInsight {
  return {
    id: "insight-1",
    title: "Folder has drifted",
    description: "Documents and notes fell out of step.",
    severity: "suggestion",
    workspacePath: "C:/work/notes",
    workspaceLabel: "Notes",
    fingerprint: "fp-1",
    status: "open",
    firstSeenAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

function snapshot(insights: ProactiveInsight[]) {
  return {
    insights,
    status: {
      attached: true,
      running: false,
      lastRunAt: null,
      config: {
        enabled: true,
        folders: [],
        includeTaskWorkspaces: true,
        cadenceMinutes: 30,
        minSeverity: "suggestion",
        dailyBrief: false,
        briefTimezone: "UTC",
      },
      level: "balanced",
      quietHours: null,
      budget: { spent: 0, limit: 3 },
      activity: [],
    },
  };
}

function setBridge(bridge: unknown): void {
  (window as unknown as { selfimpulse?: unknown }).selfimpulse = bridge;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("ProactiveTab dismissed list", () => {
  it("lists dismissed findings and restores one through the bridge", async () => {
    const dismissed = insight({
      id: "insight-dismissed",
      title: "Old finding",
      status: "dismissed",
      dismissedAt: new Date().toISOString(),
    });
    const proactiveList = vi.fn(async () => snapshot([dismissed]));
    const proactiveRestore = vi.fn(async () => ({ ...dismissed, status: "open" }));
    setBridge({
      proactiveList,
      proactiveRestore,
      proactiveRefresh: vi.fn(async () => snapshot([])),
      proactiveDismiss: vi.fn(),
      proactiveAct: vi.fn(),
      proactiveSetConfig: vi.fn(),
      proactiveSetLevel: vi.fn(),
      proactiveQuietSet: vi.fn(),
      proactiveBudgetSet: vi.fn(),
    });

    render(<ProactiveTab />);
    expect(await screen.findByText("Old finding")).toBeTruthy();
    expect(screen.getByText("Dismissed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore Old finding" }));

    await waitFor(() => expect(proactiveRestore).toHaveBeenCalledWith("insight-dismissed"));
    expect(proactiveList).toHaveBeenCalledTimes(2);
  });

  it("hides the dismissed section when nothing was put away", async () => {
    setBridge({
      proactiveList: vi.fn(async () => snapshot([insight({ id: "open-1" })])),
      proactiveRestore: vi.fn(),
      proactiveRefresh: vi.fn(),
      proactiveDismiss: vi.fn(),
      proactiveAct: vi.fn(),
      proactiveSetConfig: vi.fn(),
      proactiveSetLevel: vi.fn(),
      proactiveQuietSet: vi.fn(),
      proactiveBudgetSet: vi.fn(),
    });

    render(<ProactiveTab />);
    expect(await screen.findByText("Folder has drifted")).toBeTruthy();
    expect(screen.queryByText("Dismissed")).toBeNull();
  });
});
