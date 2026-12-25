import { beforeEach, describe, expect, it } from "vitest";
import type { Task } from "@shared/types";
import { isLive, kindOfTool, noteWork, useWork } from "./work-record";

const task = (over: Partial<Task> = {}): Task =>
  ({
    id: "t1", title: "Plan", agentId: "a1", status: "running", messages: [], artifacts: [], plan: [], folders: [],
    createdAt: "2026-01-01T10:00:00.000Z", updatedAt: "2026-01-01T10:05:00.000Z",
    steps: [
      { id: "s1", tool: "read_file", title: "Read notes", status: "ok", startedAt: "2026-01-01T10:01:00.000Z", endedAt: "2026-01-01T10:02:00.000Z" },
      { id: "s2", tool: "web_search", title: "Look up trains", status: "running", startedAt: "2026-01-01T10:03:00.000Z" },
    ],
    ...over,
  }) as unknown as Task;

describe("the work record", () => {
  beforeEach(() => useWork.setState({ runs: {}, ready: false }));

  it("sorts tools into plain kinds of work", () => {
    expect(["read_file", "write_file", "run_command", "web_search", "ask_user", "zzz"].map(kindOfTool)).toEqual([
      "read", "write", "run", "web", "ask", "other",
    ]);
  });

  it("closes a step that was cut off with its run, instead of leaving it running", () => {
    noteWork({ type: "task", task: task() });
    expect(useWork.getState().runs.t1!.steps[1]).toMatchObject({ state: "running", end: null });
    noteWork({ type: "task", task: task({ status: "paused" }) });
    const cut = useWork.getState().runs.t1!.steps[1]!;
    expect(cut.state).toBe("error");
    expect(cut.end).toBe(Date.parse("2026-01-01T10:05:00.000Z"));
  });

  it("does not count a paused run as live", () => {
    expect(isLive({ status: "paused" })).toBe(false);
    expect(isLive({ status: "waiting" })).toBe(true);
  });

  it("keeps the helpers a run called in when the run is written again", () => {
    noteWork({ type: "task", task: task() });
    noteWork({ type: "subagent", run: { id: "h1", taskId: "t1", role: "researcher", instruction: "Find", status: "running", startedAt: "2026-01-01T10:03:00.000Z" } as never });
    noteWork({ type: "task", task: task({ status: "done" }) });
    expect(useWork.getState().runs.t1!.helpers).toHaveLength(1);
  });
});
