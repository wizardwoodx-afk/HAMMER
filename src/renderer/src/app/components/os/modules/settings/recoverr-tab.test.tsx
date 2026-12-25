/**
 * Recovery tab: the honest loading / empty / error-retry states, the listed
 * run with its state chip and actions, and every action going through the
 * mocked preload bridge (recover, suspend, resume, confirmed cancel).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type {
  RecoverrAttemptView,
  RecoverrBridge,
  RecoverrControlView,
  RecoverrRunView,
  RecoverrStatusView,
} from "@shared/recoverr";
import { RecoveryTab, formatAge } from "./recoverr-tab";

vi.mock("@/lib/orbit-toast", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

const TASK = "task_00000000-0000-4000-8000-000000000001";

const run: RecoverrRunView = {
  taskId: TASK,
  title: "Fix the build",
  engine: "personal",
  state: "recoverable",
  reasons: ["interrupted-step"],
  reason: "1 unfinished step",
  runStatus: null,
  openSteps: 1,
  stagedEffects: 0,
  lastStepAt: new Date().toISOString(),
  ageMs: 65_000,
};

const suspendedRun: RecoverrRunView = {
  ...run,
  state: "suspended",
  reasons: ["recoverr-suspended"],
  reason: "suspended",
};

const status: RecoverrStatusView = {
  counts: { recoverable: 1, suspended: 0, active: 0, terminal: 0, corrupt: 0 },
  total: 1,
  scannedAt: new Date().toISOString(),
  unreadable: [],
};

const attempt: RecoverrAttemptView = {
  attemptId: "attempt-1",
  taskId: TASK,
  at: new Date().toISOString(),
  repeated: false,
  leaseEpoch: 1,
  openSteps: 1,
  rearmedTimers: 1,
  stagedEffects: [],
  runIds: [],
  auditRecorded: true,
};

function control(action: "suspend" | "resume" | "cancel"): RecoverrControlView {
  return {
    action,
    at: new Date().toISOString(),
    run: action === "suspend" ? suspendedRun : run,
  };
}

function installBridge(overrides: Partial<RecoverrBridge> = {}): RecoverrBridge {
  const bridge: RecoverrBridge = {
    status: vi.fn().mockResolvedValue(status),
    list: vi.fn().mockResolvedValue([run]),
    recover: vi.fn().mockResolvedValue(attempt),
    suspend: vi.fn().mockResolvedValue(control("suspend")),
    resume: vi.fn().mockResolvedValue(control("resume")),
    cancel: vi.fn().mockResolvedValue(control("cancel")),
    ...overrides,
  };
  (window as unknown as { selfimpulse: unknown }).selfimpulse = { recoverr: bridge };
  return bridge;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("formatAge", () => {
  it("phrases ages honestly", () => {
    expect(formatAge(0)).toBe("just now");
    expect(formatAge(30_000)).toBe("just now");
    expect(formatAge(5 * 60_000)).toBe("5m ago");
    expect(formatAge(3 * 3_600_000)).toBe("3h ago");
    expect(formatAge(2 * 86_400_000)).toBe("2d ago");
    expect(formatAge(Number.NaN)).toBe("just now");
  });
});

describe("RecoveryTab", () => {
  it("lists a real interrupted run with its state chip and actions", async () => {
    installBridge();
    render(<RecoveryTab />);

    expect(await screen.findByText("Fix the build")).toBeTruthy();
    const section = screen.getByRole("region", { name: "Interrupted runs" });
    expect(within(section).getByText("Recoverable")).toBeTruthy();
    expect(screen.getByText("personal")).toBeTruthy();
    expect(screen.getByText(/1 unfinished step · last step/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Recover" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Suspend" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  });

  it("shows the honest empty state when nothing is recoverable", async () => {
    installBridge({
      status: vi.fn().mockResolvedValue({
        ...status,
        total: 0,
        counts: { recoverable: 0, suspended: 0, active: 0, terminal: 0, corrupt: 0 },
      }),
      list: vi.fn().mockResolvedValue([]),
    });
    render(<RecoveryTab />);

    expect(await screen.findByText("Nothing to recover")).toBeTruthy();
    expect(screen.queryByText("Interrupted runs")).toBeNull();
  });

  it("names a failed read and retries it", async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(new Error("journal store unreadable"))
      .mockResolvedValue([run]);
    installBridge({ list });
    render(<RecoveryTab />);

    expect(await screen.findByText("Recovery is unavailable")).toBeTruthy();
    expect(screen.getByText("journal store unreadable")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Fix the build")).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("recovers a run through the bridge and reloads the list", async () => {
    const bridge = installBridge();
    render(<RecoveryTab />);

    await screen.findByText("Fix the build");
    fireEvent.click(screen.getByRole("button", { name: "Recover" }));

    await waitFor(() => expect(bridge.recover).toHaveBeenCalledWith({ taskId: TASK }));
    await waitFor(() => expect(bridge.list).toHaveBeenCalledTimes(2));
  });

  it("suspends a run, then offers Resume for the suspended row", async () => {
    const bridge = installBridge({
      list: vi.fn().mockResolvedValueOnce([run]).mockResolvedValue([suspendedRun]),
    });
    render(<RecoveryTab />);

    await screen.findByText("Fix the build");
    fireEvent.click(screen.getByRole("button", { name: "Suspend" }));
    await waitFor(() => expect(bridge.suspend).toHaveBeenCalledWith({ taskId: TASK }));

    const resumeButton = await screen.findByRole("button", { name: "Resume" });
    fireEvent.click(resumeButton);
    await waitFor(() => expect(bridge.resume).toHaveBeenCalledWith({ taskId: TASK }));
  });

  it("asks before cancelling and only then calls the bridge", async () => {
    const bridge = installBridge();
    render(<RecoveryTab />);

    await screen.findByText("Fix the build");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(await screen.findByText("Cancel Fix the build?")).toBeTruthy();
    expect(bridge.cancel).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel run" }));
    await waitFor(() =>
      expect(bridge.cancel).toHaveBeenCalledWith({
        taskId: TASK,
        reason: "Cancelled from Settings",
      }),
    );
  });

  it("says the bridge is missing instead of pretending the list is empty", async () => {
    render(<RecoveryTab />);
    expect(await screen.findByText("Recovery is unavailable")).toBeTruthy();
    expect(screen.getByText(/desktop bridge is unavailable/)).toBeTruthy();
  });

  it("names corrupt runs it refuses to list", async () => {
    installBridge({
      status: vi.fn().mockResolvedValue({
        ...status,
        total: 2,
        counts: { recoverable: 0, suspended: 0, active: 0, terminal: 0, corrupt: 2 },
      }),
      list: vi.fn().mockResolvedValue([]),
    });
    render(<RecoveryTab />);

    expect(
      await screen.findByText(/2 runs need repair and are not listed/),
    ).toBeTruthy();
  });
});
