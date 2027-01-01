import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { useChatHistoryStore } from "@/lib/stores/chat-history-store";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import { deleteSessionEverywhere, deleteSessionIds } from "./session-deletion";

/* One delete path for the sidebar row menu and the session header: stop a run
   in flight, delete through the session-list store exactly once, clean up a
   task the boot snapshot never knew, drop the saved history and close the
   session on screen. */

type Bridge = {
  stopTask: ReturnType<typeof vi.fn>;
  deleteTask: ReturnType<typeof vi.fn>;
};

let bridge: Bridge;

function installBridge(overrides: Partial<Bridge> = {}): void {
  bridge = {
    stopTask: vi.fn(async () => undefined),
    deleteTask: vi.fn(async () => undefined),
    ...overrides,
  };
  (window as unknown as { selfimpulse?: unknown }).selfimpulse = bridge;
}

function seedBootSession(id: string): void {
  useOsBoot.setState((s) => ({
    data: {
      ...s.data,
      sessions: [
        ...s.data.sessions,
        {
          id,
          agentId: "agent-1",
          title: id,
          status: "running",
          source: "web",
          spaceId: null,
          labels: [],
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          turns: 1,
          usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
          changeRequestId: null,
          computerId: null,
          starred: false,
          preview: "",
        },
      ],
    },
  }));
}

function seedHistory(id: string): void {
  useChatHistoryStore.setState({
    sessions: [
      {
        id,
        title: id,
        agentId: "agent-1",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        turns: [],
      },
    ],
  });
}

beforeEach(() => {
  localStorage.clear();
  installBridge();
  useSessionListStore.setState({
    renames: {},
    deleted: {},
    pinned: {},
    unread: {},
    sessionListTab: "all",
  });
  useChatHistoryStore.setState({ sessions: [] });
  useSelfImpulse.setState({ activeSessionId: null, activeModule: "home" });
  useOsBoot.setState((s) => ({ data: { ...s.data, sessions: [] } }));
});

afterEach(() => {
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("deleteSessionIds", () => {
  it("keeps the backend id first and drops duplicates and blanks", () => {
    expect(deleteSessionIds({ id: "sess-live-1", taskId: "task-9" })).toEqual([
      "task-9",
      "sess-live-1",
    ]);
    expect(deleteSessionIds({ id: "task-1", taskId: "task-1" })).toEqual(["task-1"]);
    expect(deleteSessionIds({ id: "  ", taskId: null })).toEqual([]);
  });
});

describe("deleteSessionEverywhere", () => {
  it("stops a run before deleting, and never deletes a boot task twice", async () => {
    seedBootSession("task-1");
    seedHistory("task-1");
    await deleteSessionEverywhere({ id: "task-1" });

    expect(bridge.stopTask).toHaveBeenCalledTimes(1);
    expect(bridge.stopTask).toHaveBeenCalledWith("task-1");
    await waitFor(() => expect(bridge.deleteTask).toHaveBeenCalledTimes(1));
    expect(bridge.deleteTask).toHaveBeenCalledWith("task-1");
    await waitFor(() =>
      expect(useSessionListStore.getState().deleted["task-1"]).toBe(true),
    );
    expect(useChatHistoryStore.getState().sessions).toHaveLength(0);
  });

  it("still deletes a task the boot snapshot never knew", async () => {
    await deleteSessionEverywhere({ id: "task-new" });
    expect(bridge.stopTask).toHaveBeenCalledWith("task-new");
    expect(bridge.deleteTask).toHaveBeenCalledTimes(1);
    expect(bridge.deleteTask).toHaveBeenCalledWith("task-new");
  });

  it("closes the session when it is the one on screen", async () => {
    seedBootSession("task-1");
    useSelfImpulse.setState({ activeSessionId: "task-1", activeModule: "session" });
    await deleteSessionEverywhere({ id: "task-1" });
    expect(useSelfImpulse.getState().activeSessionId).toBeNull();
    expect(useSelfImpulse.getState().activeModule).toBe("sessions");
  });

  it("leaves another open session alone", async () => {
    seedBootSession("task-1");
    useSelfImpulse.setState({ activeSessionId: "task-2", activeModule: "session" });
    await deleteSessionEverywhere({ id: "task-1" });
    expect(useSelfImpulse.getState().activeSessionId).toBe("task-2");
  });

  it("swallows a stop/delete the backend refuses for a local-only thread", async () => {
    installBridge({
      stopTask: vi.fn(async () => {
        throw new Error("Task not found.");
      }),
      deleteTask: vi.fn(async () => {
        throw new Error("Task not found.");
      }),
    });
    await expect(
      deleteSessionEverywhere({ id: "sess-live-local" }),
    ).resolves.toBeUndefined();
    expect(useSessionListStore.getState().deleted["sess-live-local"]).toBe(true);
  });
});
