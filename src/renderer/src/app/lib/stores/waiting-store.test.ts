import { afterEach, describe, expect, it } from "vitest";
import type {
  ApprovalRequest,
  ComputerHandoffView,
  TaskEvent,
} from "@shared/types";
import {
  noteApproval,
  noteTaskEvent,
  onSettled,
  openRequests,
  settledTaskId,
  useWaitingStore,
  waitingKindOf,
} from "./waiting-store";

function request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: "ap-1",
    taskId: "task_1",
    tool: "write_file",
    title: "Write the note",
    summary: "Needs your yes",
    risk: "medium",
    allowAlways: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function handoff(state: ComputerHandoffView["state"]): ComputerHandoffView {
  const parked = state === "requested" || state === "taken" || state === "expired";
  return {
    scope: "desktop",
    state,
    blocked: parked,
    blockReason: null,
    active: parked
      ? {
          id: "h1",
          scope: "desktop",
          state: state as "requested" | "taken" | "expired",
          reason: "Sign in to the banking tab",
          ttlMs: 600_000,
          createdAt: "2026-01-01T00:00:00.000Z",
          expiresAt: "2026-01-01T00:10:00.000Z",
          events: [],
        }
      : null,
  };
}

function items() {
  return Object.values(useWaitingStore.getState().items);
}

afterEach(() => {
  useWaitingStore.getState().settleAll();
});

describe("waiting store - what genuinely needs a person", () => {
  it("starts empty: no chip for a workspace with nothing pending", () => {
    expect(items()).toEqual([]);
    expect(useWaitingStore.getState().handoff).toBeNull();
  });

  it("counts one pending approval once, even when the broker republishes it", () => {
    noteApproval(request());
    const first = items()[0];
    expect(first).toMatchObject({ id: "ap-1", kind: "approval", taskId: "task_1" });

    noteApproval(request({ summary: "Escalated: second approver" }));
    expect(items()).toHaveLength(1);
    /* a republish keeps the original instant instead of resetting the age */
    expect(items()[0]?.since).toBe(first?.since);
  });

  it("reads an options request as a question, not a permission", () => {
    expect(waitingKindOf(request({ options: ["a.md", "b.md"] }))).toBe("question");
    expect(waitingKindOf(request({ tool: "clarify", options: undefined }))).toBe("question");
    expect(waitingKindOf(request({ tool: "ask_user", options: undefined }))).toBe("question");
    expect(waitingKindOf(request())).toBe("approval");
  });

  it("drops one ask when it is answered or dismissed by id", () => {
    noteApproval(request());
    noteApproval(request({ id: "ap-2" }));
    expect(items()).toHaveLength(2);
    useWaitingStore.getState().settle("ap-1");
    expect(items().map((item) => item.id)).toEqual(["ap-2"]);
  });

  it("clears every ask of a run when that run settles", () => {
    noteApproval(request());
    noteApproval(request({ id: "q-1", taskId: "task_1", tool: "clarify" }));
    noteApproval(request({ id: "ap-other", taskId: "task_2" }));

    noteTaskEvent({ type: "status", taskId: "task_1", status: "done" });
    expect(items().map((item) => item.id)).toEqual(["ap-other"]);
  });

  it("keeps asks while a run is still working, and drops them once it is stopped", () => {
    noteApproval(request());
    noteTaskEvent({ type: "status", taskId: "task_1", status: "running" });
    expect(items()).toHaveLength(1);
    noteTaskEvent({ type: "status", taskId: "task_1", status: "paused" });
    expect(items()).toEqual([]);
  });

  it("reads a full task snapshot's settled status too", () => {
    const event = {
      type: "task",
      task: { id: "task_3", status: "done" },
    } as unknown as TaskEvent;
    expect(settledTaskId(event)).toBe("task_3");
  });

  it("counts a parked computer handoff and drops it when released", () => {
    useWaitingStore.getState().setHandoff(handoff("requested"));
    expect(items()).toMatchObject([{ id: "handoff:desktop", kind: "handoff" }]);

    useWaitingStore.getState().setHandoff(handoff("taken"));
    expect(items()).toHaveLength(1);

    useWaitingStore.getState().setHandoff(handoff("idle"));
    expect(items()).toEqual([]);
  });

  it("clears everything on demand", () => {
    noteApproval(request());
    useWaitingStore.getState().setHandoff(handoff("requested"));
    useWaitingStore.getState().settleAll();
    expect(items()).toEqual([]);
    expect(useWaitingStore.getState().handoff).toBeNull();
  });
});

describe("waiting store - a chat opened after the question", () => {
  it("still has the whole request, and takes a republished one", () => {
    noteApproval(request({ title: "First" }));
    noteApproval(request({ title: "Second" }));
    expect(openRequests(useWaitingStore.getState().items).map((r) => r.title)).toEqual(["Second"]);
  });

  it("tells every open card when a request was answered elsewhere", () => {
    noteApproval(request());
    const gone: string[] = [];
    const off = onSettled((ids) => gone.push(...ids));
    useWaitingStore.getState().settle("ap-1");
    off();
    expect(gone).toEqual(["ap-1"]);
    expect(openRequests(useWaitingStore.getState().items)).toEqual([]);
  });
});
