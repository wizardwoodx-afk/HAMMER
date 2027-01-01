import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProactiveLoopHub } from "./index";
import { ProactiveFindingsCard } from "./watcher-feed";

/* A failed overview read is an error with a retry - not a loader that never
   ends, and not a zeroed loop. */

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

const overview = {
  paused: false,
  watchedCoworkers: 0,
  openInitiatives: 0,
  openNudges: 0,
  spendTodayMicros: 0,
  dailyCapMicros: 0,
};

function stub(overviewRead: ReturnType<typeof vi.fn>): void {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = {
    proactivePending: async () => [],
    proactiveLog: async () => [],
    agentSystems: {
      proactiveLoop: {
        overview: overviewRead,
        watches: { list: async () => [] },
        initiatives: { list: async () => [] },
        nudges: { list: async () => [] },
      },
    },
  };
}

describe("ProactiveLoopHub", () => {
  it("shows the read failure with a retry, then the loop", async () => {
    const overviewRead = vi
      .fn()
      .mockRejectedValueOnce(new Error("state file unreadable"))
      .mockResolvedValueOnce(overview);
    stub(overviewRead);

    render(<ProactiveLoopHub />);

    expect(await screen.findByText("Could not read the proactive loop")).toBeTruthy();
    expect(screen.getByText("state file unreadable")).toBeTruthy();
    expect(screen.queryByText("Running")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(screen.getByText("Running")).toBeTruthy());
    expect(overviewRead).toHaveBeenCalledTimes(2);
  });
});

describe("ProactiveFindingsCard", () => {
  it("shows pending findings and the recent activity log from the bridge", async () => {
    const pendingRead = vi.fn().mockResolvedValue([
      {
        id: "finding-1",
        title: "Patch left uncommitted",
        description: "The working tree has changes from yesterday.",
        severity: "suggestion",
        suggestedAction: "Review the diff",
        timestamp: "2026-12-25T08:00:00.000Z",
        workspacePath: "D:/project",
        workspaceLabel: "Project",
        fingerprint: "fp-1",
        status: "open",
        firstSeenAt: "2026-12-25T07:00:00.000Z",
        lastSeenAt: "2026-12-25T08:00:00.000Z",
      },
    ]);
    const logRead = vi.fn().mockResolvedValue([
      {
        id: "log-1",
        at: "2026-12-25T08:01:00.000Z",
        kind: "raised",
        title: "Finding raised",
        detail: "Raised by the workspace observer.",
      },
    ]);
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      proactivePending: pendingRead,
      proactiveLog: logRead,
    };

    render(<ProactiveFindingsCard />);

    expect(await screen.findByText("Patch left uncommitted")).toBeTruthy();
    expect(screen.getByText("The working tree has changes from yesterday.")).toBeTruthy();
    expect(screen.getByText("Raised by the workspace observer.")).toBeTruthy();
    expect(logRead).toHaveBeenCalledWith(25);
    expect(pendingRead).toHaveBeenCalledTimes(1);
  });

  it("reports each failed read honestly instead of showing an empty inbox", async () => {
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      proactivePending: vi.fn().mockRejectedValue(new Error("pending state unreadable")),
      proactiveLog: vi.fn().mockResolvedValue([]),
    };

    render(<ProactiveFindingsCard />);

    expect(await screen.findByText(/pending state unreadable/)).toBeTruthy();
    expect(screen.getByText(/activity log is empty/)).toBeTruthy();
  });
});
