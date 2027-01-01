import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  SubagentSwitchboardRunView,
  SubagentSwitchboardView,
} from "@shared/types";
import { SwitchboardPanel } from "./switchboard-panel";

function makeRun(overrides: Partial<SubagentSwitchboardRunView> = {}): SubagentSwitchboardRunView {
  return {
    id: "sb-1",
    slot: "research-slot",
    role: "researcher",
    status: "running",
    started: "2026-12-25T10:00:00.000Z",
    ended: null,
    ...overrides,
  };
}

describe("SwitchboardPanel", () => {
  const originalSelfImpulse = (window as unknown as { selfimpulse?: unknown }).selfimpulse;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = originalSelfImpulse;
  });

  it("shows the unavailable state when the desktop bridge lacks the switchboard API", async () => {
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {};
    render(<SwitchboardPanel />);
    expect(await screen.findByText(/unavailable outside the desktop bridge/i)).toBeTruthy();
  });

  it("shows a loading state while the switchboard has not answered", () => {
    const pending = new Promise<SubagentSwitchboardView>(() => {});
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {
      subagentsSwitchboard: vi.fn(() => pending),
    };
    render(<SwitchboardPanel />);
    expect(screen.getByText(/Loading background subagents/i)).toBeTruthy();
  });

  it("lists runs with status and role, and cancels only cancellable runs through IPC", async () => {
    const listMock = vi.fn().mockResolvedValue({
      runs: [
        makeRun({ id: "sb-running", slot: "research-slot", role: "researcher", status: "running" }),
        makeRun({ id: "sb-done", slot: "review-slot", role: null, status: "succeeded" }),
        makeRun({ id: "sb-spawning", slot: "ops-slot", role: "operator", status: "spawning" }),
      ],
      calls: [{ id: "call-1", state: "ringing" }],
    } satisfies SubagentSwitchboardView);
    const cancelMock = vi.fn().mockResolvedValue(true);
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {
      subagentsSwitchboard: listMock,
      subagentCancel: cancelMock,
    };

    render(<SwitchboardPanel />);

    expect(await screen.findByText("research-slot")).toBeTruthy();
    expect(screen.getByText("review-slot")).toBeTruthy();
    expect(screen.getByText("ops-slot")).toBeTruthy();
    expect(screen.getByText("Researcher")).toBeTruthy();
    expect(screen.getByText("Role not recorded")).toBeTruthy();
    expect(screen.getByText("2 active")).toBeTruthy();
    expect(screen.getByText(/1 live call on the switchboard/i)).toBeTruthy();

    expect(screen.getByRole("button", { name: "Cancel research-slot" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel ops-slot" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel review-slot" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Cancel research-slot" }));
    await waitFor(() => expect(cancelMock).toHaveBeenCalledWith("sb-running"));
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
  });

  it("reports a refused cancel without pretending the run stopped", async () => {
    const listMock = vi.fn().mockResolvedValue({
      runs: [makeRun({ id: "sb-running", slot: "research-slot", status: "running" })],
      calls: [],
    });
    const cancelMock = vi.fn().mockResolvedValue(false);
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {
      subagentsSwitchboard: listMock,
      subagentCancel: cancelMock,
    };

    render(<SwitchboardPanel />);
    await screen.findByText("research-slot");
    fireEvent.click(screen.getByRole("button", { name: "Cancel research-slot" }));

    expect(await screen.findByText(/was not cancelled/i)).toBeTruthy();
  });

  it("shows an honest empty state when no runs were recorded", async () => {
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {
      subagentsSwitchboard: vi.fn().mockResolvedValue({ runs: [], calls: [] }),
      subagentCancel: vi.fn(),
    };
    render(<SwitchboardPanel />);
    expect(await screen.findByText(/No background subagents have been started yet/i)).toBeTruthy();
  });

  it("shows an error with retry, then recovers on the next load", async () => {
    const listMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("switchboard offline"))
      .mockResolvedValueOnce({
        runs: [makeRun({ id: "sb-running", slot: "research-slot", status: "running" })],
        calls: [],
      });
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {
      subagentsSwitchboard: listMock,
      subagentCancel: vi.fn(),
    };

    render(<SwitchboardPanel />);
    expect(await screen.findByText(/Could not load the switchboard/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Try again/i }));
    expect(await screen.findByText("research-slot")).toBeTruthy();
  });
});
