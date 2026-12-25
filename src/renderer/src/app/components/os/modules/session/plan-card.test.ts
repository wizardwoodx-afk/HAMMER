import { describe, expect, it } from "vitest";
import { planLadder } from "./plan-card";
import type { LiveToolCall } from "./use-live-session";

const call = (id: string, tool: string, status: LiveToolCall["status"] = "done") =>
  ({ id, tool, status, input: "", output: "" }) as LiveToolCall;
const plan = (planFinished: boolean) => ({ ...call("plan:t", "todo.write"), planFinished });

describe("planLadder", () => {
  it("closes the list when the run finished", () => {
    const p = plan(true);
    expect(planLadder(3, p, { toolCalls: [p] }).states).toEqual(["done", "done", "done"]);
  });

  it("does not claim a stopped run did the rest", () => {
    const p = plan(false);
    const calls = [p, call("a", "update_plan"), call("b", "read_file")];
    expect(planLadder(3, p, { toolCalls: calls, stopKind: "user" }).states).toEqual([
      "done",
      "pending",
      "pending",
    ]);
    /* the same chat opened later carries no stopKind, only the record */
    expect(planLadder(3, p, { toolCalls: calls }).done).toBe(1);
  });

  it("never ticks the last step before the run is over", () => {
    const p = plan(false);
    const calls = [p, ...["a", "b", "c", "d"].map((id) => call(id, "read_file"))];
    expect(planLadder(3, p, { toolCalls: calls, streaming: true }).states).toEqual([
      "done",
      "done",
      "active",
    ]);
    expect(planLadder(3, p, { toolCalls: calls, error: "no" }).states[2]).toBe("pending");
  });

  it("does not count writing the plan, or a failed call, as progress", () => {
    const p = plan(false);
    const calls = [p, call("a", "update_plan"), call("b", "run_command", "error")];
    expect(planLadder(2, p, { toolCalls: calls, streaming: true }).states).toEqual([
      "active",
      "pending",
    ]);
  });
});
