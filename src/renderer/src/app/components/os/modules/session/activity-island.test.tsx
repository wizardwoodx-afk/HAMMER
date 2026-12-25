import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SubagentRun } from "@shared/types";
import { ActivityIsland } from "./live-strip";

/* The island is ONE pill. Its sub-agent count opens the roster popover
   anchored to the pill; a row choice hands the run id up (the view then
   opens the Task monitor focused on it). Any other count keeps the Task
   monitor shortcut, and a pill with nothing to open is plain text. */

function run(partial: Partial<SubagentRun> = {}): SubagentRun {
  return {
    id: "run_1",
    taskId: "task_1",
    role: "research",
    instruction: "Read the docs",
    status: "completed",
    startedAt: "2026-12-18T10:00:00.000Z",
    endedAt: "2026-12-18T10:00:42.000Z",
    ...partial,
  };
}

const VIEW = {
  goal: false,
  subagents: 1,
  shells: 0,
  files: 0,
  added: 0,
  removed: 0,
  clock: null,
};

afterEach(cleanup);

describe("activity island sub-agent roster", () => {
  it("opens the roster from the pill and hands the chosen run up", () => {
    const onOpenRun = vi.fn();
    render(
      <ActivityIsland
        statusText="Working"
        isStreaming
        view={VIEW}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[run()]}
        onOpenRun={onOpenRun}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /running subagent/ }));
    fireEvent.click(screen.getByRole("button", { name: /Research sub-agent, Done/ }));
    expect(onOpenRun).toHaveBeenCalledWith("run_1");
  });

  it("keeps the monitor shortcut when there are no roster rows", () => {
    const onPressMonitor = vi.fn();
    render(
      <ActivityIsland
        statusText="Working"
        isStreaming
        view={VIEW}
        monitorOpen={false}
        onPressMonitor={onPressMonitor}
        runs={[]}
        onOpenRun={() => undefined}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /open the task monitor/i }),
    );
    expect(onPressMonitor).toHaveBeenCalledTimes(1);
  });

  it("stays plain text with nothing to open", () => {
    render(
      <ActivityIsland
        statusText="Idle"
        isStreaming={false}
        view={{ ...VIEW, subagents: 0 }}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[]}
        onOpenRun={() => undefined}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows the goal alone, with no roster trigger", () => {
    render(
      <ActivityIsland
        statusText="Following goal"
        isStreaming
        view={{ ...VIEW, goal: true }}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[run()]}
        onOpenRun={() => undefined}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Following goal")).toBeTruthy();
  });
});
