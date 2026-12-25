import { afterEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@shared/types";
import {
  refreshMessageReactions,
  useMessageReactionsStore,
} from "./message-reactions-store";

type WindowWithBridge = { selfimpulse?: unknown };

function taskWith(messages: Task["messages"]): Task {
  return { id: "task-1", messages } as unknown as Task;
}

function installBridge(bridge: Record<string, unknown>): void {
  (window as unknown as WindowWithBridge).selfimpulse = bridge;
}

afterEach(() => {
  useMessageReactionsStore.getState().forget();
  delete (window as unknown as WindowWithBridge).selfimpulse;
});

describe("message reactions store", () => {
  it("hydrates reactions and their authors per message from one task record", () => {
    useMessageReactionsStore.getState().hydrate(
      taskWith([
        { id: "m1", role: "assistant", content: "a", createdAt: "x", reactions: ["✅"], reactionAuthors: { "✅": "agent" } },
        { id: "m2", role: "user", content: "b", createdAt: "x", reactions: ["👍"] },
        { id: "m3", role: "user", content: "c", createdAt: "x" },
      ]),
    );
    const state = useMessageReactionsStore.getState();
    expect(state.reactions).toEqual({ m1: ["✅"], m2: ["👍"] });
    expect(state.authors).toEqual({ m1: { "✅": "agent" } });
  });

  it("shares one backend read per task across every row that asks at once", async () => {
    const getTask = vi.fn(async () =>
      taskWith([
        { id: "m1", role: "assistant", content: "a", createdAt: "x", reactions: ["🎉"] },
      ]),
    );
    installBridge({ getTask });
    await Promise.all([refreshMessageReactions("task-1"), refreshMessageReactions("task-1")]);
    expect(getTask).toHaveBeenCalledTimes(1);
    expect(useMessageReactionsStore.getState().reactions["m1"]).toEqual(["🎉"]);
    /* once settled, the next ask is a fresh read: reactions can change */
    await refreshMessageReactions("task-1");
    expect(getTask).toHaveBeenCalledTimes(2);
  });

  it("resolves quietly without a bridge and keeps the last known state on a failed read", async () => {
    await expect(refreshMessageReactions("task-1")).resolves.toBeUndefined();

    useMessageReactionsStore.getState().hydrate(
      taskWith([
        { id: "m1", role: "assistant", content: "a", createdAt: "x", reactions: ["❤️"] },
      ]),
    );
    installBridge({ getTask: vi.fn(async () => Promise.reject(new Error("offline"))) });
    await expect(refreshMessageReactions("task-1")).resolves.toBeUndefined();
    expect(useMessageReactionsStore.getState().reactions["m1"]).toEqual(["❤️"]);
  });

  it("does not let a slow task read overwrite a newer reaction answer", async () => {
    let resolveRead: (task: Task) => void = () => undefined;
    installBridge({
      getTask: vi.fn(
        () =>
          new Promise<Task>((resolve) => {
            resolveRead = resolve;
          }),
      ),
    });
    const pending = refreshMessageReactions("task-1");
    /* the toggle's own response lands while the read is still in flight */
    useMessageReactionsStore.getState().hydrate(
      taskWith([
        { id: "m1", role: "assistant", content: "a", createdAt: "x", reactions: ["🚀"] },
      ]),
    );
    resolveRead(
      taskWith([
        { id: "m1", role: "assistant", content: "a", createdAt: "x", reactions: ["👍"] },
      ]),
    );
    await pending;
    expect(useMessageReactionsStore.getState().reactions["m1"]).toEqual(["🚀"]);
  });
});
