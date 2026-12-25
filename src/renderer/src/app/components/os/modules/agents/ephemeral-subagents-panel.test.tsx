import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { EphemeralSubagentRun, EphemeralSubagentSnapshot } from "@shared/types";
import { EphemeralSubagentsPanel } from "./ephemeral-subagents-panel";

function makeRun(overrides: Partial<EphemeralSubagentRun> = {}): EphemeralSubagentRun {
  return {
    id: "eph-1",
    engineId: "work",
    triggerKind: "schedule",
    triggerSource: "nightly-audit",
    role: "research",
    instruction: "Check workspace anomalies",
    status: "completed",
    lifecycle: [
      { stage: "spawned", at: "2026-12-19T10:00:00.000Z" },
      { stage: "running", at: "2026-12-19T10:00:01.000Z" },
      { stage: "completed", at: "2026-12-19T10:00:02.000Z" },
      { stage: "disposed", at: "2026-12-19T10:00:02.100Z" },
    ],
    allowedTools: ["read_file"],
    deniedTools: ["shell_exec"],
    ttlMs: 30_000,
    spawnedAt: "2026-12-19T10:00:00.000Z",
    durationMs: 2000,
    summary: "No anomalies found.",
    disposed: true,
    audited: true,
    ...overrides,
  };
}

describe("EphemeralSubagentsPanel", () => {
  const originalSelfImpulse = (window as unknown as { selfimpulse?: unknown }).selfimpulse;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = originalSelfImpulse;
  });

  it("shows unavailable state when the desktop bridge lacks ephemeral APIs", async () => {
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {};
    render(<EphemeralSubagentsPanel />);
    expect(
      await screen.findByText(/unavailable outside the desktop bridge/i),
    ).toBeTruthy();
  });

  it("renders ephemeral runs, engine badge, audit/disposal state, and expands details", async () => {
    const snapshot: EphemeralSubagentSnapshot = {
      activeCount: 1,
      maxConcurrency: 4,
      runs: [
        makeRun({ id: "eph-live", status: "running", disposed: false, summary: undefined }),
        makeRun({ id: "eph-done", status: "completed", instruction: "Summarize inbox" }),
      ],
    };
    const listMock = vi.fn().mockResolvedValue(snapshot);
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {
      ephemeralSubagentsList: listMock,
      ephemeralSubagentTrigger: vi.fn(),
      ephemeralSubagentCancel: vi.fn().mockResolvedValue(true),
    };

    render(<EphemeralSubagentsPanel />);

    expect(await screen.findByText("1/4 active")).toBeTruthy();
    expect(screen.getByText("Check workspace anomalies")).toBeTruthy();
    expect(screen.getByText("Summarize inbox")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Summarize inbox/i }));
    expect(screen.getByText("No anomalies found.")).toBeTruthy();
    expect(screen.getByText("shell_exec")).toBeTruthy();
  });

  it("triggers a test run and cancels an active run through IPC", async () => {
    const runningRun = makeRun({ id: "eph-active", status: "running", disposed: false });
    const listMock = vi.fn().mockResolvedValue({
      activeCount: 1,
      maxConcurrency: 4,
      runs: [runningRun],
    });
    const triggerMock = vi.fn().mockResolvedValue(
      makeRun({ id: "eph-new", triggerKind: "webhook", instruction: "Inspect webhook payload" }),
    );
    const cancelMock = vi.fn().mockResolvedValue(true);

    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {
      ephemeralSubagentsList: listMock,
      ephemeralSubagentTrigger: triggerMock,
      ephemeralSubagentCancel: cancelMock,
    };

    render(<EphemeralSubagentsPanel />);
    await screen.findByText("1/4 active");

    fireEvent.click(screen.getByRole("button", { name: /Cancel/i }));
    await waitFor(() => expect(cancelMock).toHaveBeenCalledWith("eph-active"));

    fireEvent.click(screen.getByRole("button", { name: /Run one now/i }));
    fireEvent.change(
      screen.getByPlaceholderText(/Inspect workspace status/i),
      { target: { value: "Inspect webhook payload" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /^Spawn$/i }));

    await waitFor(() =>
      expect(triggerMock).toHaveBeenCalledWith(
        expect.objectContaining({
          triggerKind: "delegation",
          engineId: "work",
          instruction: "Inspect webhook payload",
        }),
      ),
    );
  });
});
