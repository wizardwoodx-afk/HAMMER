import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ApprovalRequest } from "@shared/types";
import {
  noteApproval,
  noteTaskEvent,
  useWaitingStore,
} from "@/lib/stores/waiting-store";
import { WaitingChip } from "./top-bar";

/* The maximize control swaps to a restore glyph when the window is maximized.
   It used to wear the Copy icon mirrored (-scale-x-100) — at 14px that reads
   as "x²" in the titlebar, not as "restore". The control must draw the real
   window-state pair: a square while maximized-able, a smaller offset square
   (the un-maximize mark) once maximized. */
describe("window controls (top bar)", () => {
  const source = readFileSync(resolve(__dirname, "top-bar.tsx"), "utf8");

  it("draws the restore state as an un-maximize mark, not a mirrored Copy glyph", () => {
    expect(source).not.toMatch(/<Copy[^>]*-scale-x-100/);
  });

  it("pairs maximize with a plain square and restore with the offset-square glyph", () => {
    const controls = source.slice(source.indexOf("function WindowControls"));
    expect(controls).toMatch(/RestoreSquare/);
    expect(controls).toMatch(/<Square\b/);
  });
});

/* One window frame: the title bar and the status line are the same chrome,
   so they share one 16px inset (on the 4pt grid; 14px was off it), and the
   caption buttons cancel that inset exactly to reach the window edge. */
describe("window chrome frame", () => {
  const top = readFileSync(resolve(__dirname, "top-bar.tsx"), "utf8");
  const status = readFileSync(resolve(__dirname, "status-bar.tsx"), "utf8");

  it("top and status bars share the same 16px inset", () => {
    expect(top).toContain("px-4 [");
    expect(status).toContain("px-4 text-[length:var(--t-11)]");
    expect(top).not.toContain("px-3.5");
    expect(status).not.toContain("px-3.5");
  });

  it("window controls reach the window edge", () => {
    expect(top).toContain("-mr-4");
    expect(top).not.toContain("-mr-3");
  });
});

/* The header's "N waiting" chip is a claim about the person. It counts only
   parked asks from the waiting store (approvals, questions, handoffs), never a
   boot snapshot of session statuses - a settled run used to keep the chip
   alive while the session itself read Done. */
describe("waiting chip (top bar)", () => {
  function approval(): ApprovalRequest {
    return {
      id: "ap-1",
      taskId: "task_1",
      tool: "write_file",
      title: "Write the note",
      summary: "Needs your yes",
      risk: "medium",
      allowAlways: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
  }

  afterEach(() => {
    cleanup();
    useWaitingStore.getState().settleAll();
  });

  it("renders nothing when nothing is pending", () => {
    const { container } = render(<WaitingChip onOpen={() => undefined} />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByText(/waiting/)).toBeNull();
  });

  it("shows 1 waiting for one pending approval", () => {
    act(() => noteApproval(approval()));
    render(<WaitingChip onOpen={() => undefined} />);
    const chip = screen.getByRole("button", { name: "Open the session waiting for you" });
    expect(chip.textContent).toContain("1 waiting");
  });

  it("hides again when the run settles", () => {
    act(() => noteApproval(approval()));
    const { container } = render(<WaitingChip onOpen={() => undefined} />);
    expect(container.firstChild).not.toBeNull();

    act(() => noteTaskEvent({ type: "status", taskId: "task_1", status: "done" }));
    expect(container.firstChild).toBeNull();
  });

  it("opens the session of the first pending ask", () => {
    act(() => noteApproval(approval()));
    const opened: (string | null)[] = [];
    render(<WaitingChip onOpen={(taskId) => opened.push(taskId)} />);
    screen
      .getByRole("button", { name: "Open the session waiting for you" })
      .click();
    expect(opened).toEqual(["task_1"]);
  });
});
