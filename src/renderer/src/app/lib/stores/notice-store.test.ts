import { beforeEach, describe, expect, it } from "vitest";
import type { Task, TaskEvent } from "@shared/types";
import { noticeFrom, useNotices } from "./notice-store";

const event = (id: string, status: string, over: Partial<Task> = {}): TaskEvent =>
  ({ type: "task", task: { id, title: "Trip", agentId: "a1", status, messages: [{ role: "assistant", content: "**All booked.** See below" }], steps: [], ...over } }) as unknown as TaskEvent;

describe("notices", () => {
  beforeEach(() => useNotices.setState({ notices: [] }));

  it("speaks when a run it saw going has ended, and quotes the reply plainly", () => {
    expect(noticeFrom(event("n1", "running"), null)).toBeNull();
    expect(noticeFrom(event("n1", "done"), null)).toMatchObject({ kind: "done", body: "All booked. See below", read: false });
    expect(noticeFrom(event("n1", "done"), null)).toBeNull();
  });

  it("says nothing about an old finished chat that is only being loaded", () => {
    expect(noticeFrom(event("n2", "done"), null)).toBeNull();
  });

  it("arrives read when you are already in that chat", () => {
    noticeFrom(event("n3", "running"), null);
    expect(noticeFrom(event("n3", "error", { error: "No key" } as never), "n3")).toMatchObject({ kind: "problem", body: "No key", read: true });
  });

  it("removes a question once it is answered, and keeps the rest", () => {
    const add = useNotices.getState().add;
    add({ id: "ask:1", kind: "needs", taskId: "t", agentId: "", title: "", body: "" });
    add({ id: "run:2", kind: "done", taskId: "t", agentId: "", title: "", body: "" });
    useNotices.getState().settle("t");
    expect(useNotices.getState().notices.map((entry) => entry.id)).toEqual(["run:2"]);
  });
});
