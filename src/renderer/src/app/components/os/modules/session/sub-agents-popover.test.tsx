import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SubagentRun } from "@shared/types";
import {
  SUBAGENT_ROW_LIMIT,
  SubAgentsPopover,
  formatRunSpan,
  orderRuns,
  popoverStatusWord,
} from "./sub-agents-popover";

/* The roster popover behind the island's sub-agent count is a projection of
   the REAL registry: one row per SubagentRun, its own status as a shape cue,
   its own instruction snippet and its own stamped duration. */

function run(partial: Partial<SubagentRun> = {}): SubagentRun {
  return {
    id: "run_1",
    taskId: "task_1",
    role: "research",
    instruction: "Read the docs",
    status: "completed",
    startedAt: "2026-12-18T10:00:00.000Z",
    endedAt: "2026-12-18T10:26:06.000Z",
    ...partial,
  };
}

function rows(): HTMLElement[] {
  return screen.queryAllByRole("button", { name: /sub-agent, / });
}

afterEach(cleanup);

describe("formatRunSpan", () => {
  it("carries padded minutes and seconds", () => {
    expect(formatRunSpan(26 * 60_000 + 6_000)).toBe("26m 06s");
  });

  it("keeps short spans in seconds and long ones in hours", () => {
    expect(formatRunSpan(42_000)).toBe("42s");
    expect(formatRunSpan(0)).toBe("0s");
    expect(formatRunSpan(64 * 60_000)).toBe("1h 04m");
  });
});

describe("popoverStatusWord", () => {
  it("names every registry status", () => {
    expect(popoverStatusWord("running")).toBe("Running");
    expect(popoverStatusWord("completed")).toBe("Done");
    expect(popoverStatusWord("failed")).toBe("Error");
    expect(popoverStatusWord("cancelled")).toBe("Cancelled");
  });
});

describe("orderRuns", () => {
  it("leads with running work and keeps the registry order otherwise", () => {
    const a = run({ id: "a", status: "completed", startedAt: "2026-12-18T10:00:00.000Z" });
    const b = run({ id: "b", status: "running", startedAt: "2026-12-18T10:01:00.000Z" });
    const c = run({ id: "c", status: "failed", startedAt: "2026-12-18T10:02:00.000Z" });
    expect(orderRuns([a, b, c]).map((r) => r.id)).toEqual(["b", "a", "c"]);
  });
});

describe("sub-agents popover", () => {
  it("renders one row per real run: name, instruction and stamped duration", () => {
    render(
      <SubAgentsPopover
        runs={[
          run(),
          run({ id: "run_2", role: "verify", instruction: "Check the diff", endedAt: "2026-12-18T10:01:30.000Z" }),
        ]}
        onOpenRun={() => undefined}
      />,
    );
    expect(rows()).toHaveLength(2);
    expect(screen.getByText("Research")).toBeTruthy();
    expect(screen.getByText("Read the docs")).toBeTruthy();
    expect(screen.getByText("Verify")).toBeTruthy();
    expect(screen.getByText("Check the diff")).toBeTruthy();
    expect(screen.getByText("26m 06s")).toBeTruthy();
    expect(screen.getByText("1m 30s")).toBeTruthy();
  });

  it("carries the status as a word and a shape, not colour alone", () => {
    render(
      <SubAgentsPopover
        runs={[
          run({ id: "r1", status: "completed" }),
          run({ id: "r2", status: "failed" }),
          run({ id: "r3", status: "cancelled" }),
          run({ id: "r4", status: "running", startedAt: new Date().toISOString() }),
        ]}
        onOpenRun={() => undefined}
      />,
    );
    expect(screen.getByRole("button", { name: /Research sub-agent, Done/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Research sub-agent, Error/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Research sub-agent, Cancelled/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Research sub-agent, Running/ })).toBeTruthy();
  });

  it("hands the chosen run id to the monitor opener", () => {
    const onOpenRun = vi.fn();
    render(<SubAgentsPopover runs={[run({ id: "run_9" })]} onOpenRun={onOpenRun} />);
    fireEvent.click(rows()[0]!);
    expect(onOpenRun).toHaveBeenCalledWith("run_9");
  });

  it("caps the list and expands with Show more", () => {
    const many = Array.from({ length: SUBAGENT_ROW_LIMIT + 2 }, (_, i) =>
      run({ id: `run_${i}`, startedAt: `2026-12-18T10:0${i}:00.000Z` }),
    );
    render(<SubAgentsPopover runs={many} onOpenRun={() => undefined} />);
    expect(rows()).toHaveLength(SUBAGENT_ROW_LIMIT);
    fireEvent.click(screen.getByRole("button", { name: /Show 2 more/ }));
    expect(rows()).toHaveLength(SUBAGENT_ROW_LIMIT + 2);
  });

  it("invents nothing for an empty roster", () => {
    render(<SubAgentsPopover runs={[]} onOpenRun={() => undefined} />);
    expect(rows()).toHaveLength(0);
    expect(screen.getByText("No sub-agent runs yet")).toBeTruthy();
  });

  it("offers the whole monitor from the footer when wired", () => {
    const onOpenMonitor = vi.fn();
    render(
      <SubAgentsPopover
        runs={[run()]}
        onOpenRun={() => undefined}
        onOpenMonitor={onOpenMonitor}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Task monitor/ }));
    expect(onOpenMonitor).toHaveBeenCalledTimes(1);
  });
});
