import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatHistoryStore, type PersistedTurn } from "./chat-history-store";

/* Every persisted change used to serialize the WHOLE history blob and write
   it to localStorage synchronously; a streaming session writes its turn log
   repeatedly. The storage now coalesces writes on a trailing edge (same key,
   same JSON shape), flushing on pagehide. */

const KEY = "selfimpulse.chat-history.v1";

function turn(id: string): PersistedTurn {
  return {
    id,
    role: "user",
    content: id,
    startedAt: new Date(0).toISOString(),
    durationMs: 0,
  };
}

describe("chat history persistence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    useChatHistoryStore.setState({ sessions: [] });
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("coalesces a burst of turn writes into one trailing write", () => {
    const spy = vi.spyOn(localStorage, "setItem");
    const writes = () => spy.mock.calls.filter(([key]) => key === KEY).length;

    const { recordTurns } = useChatHistoryStore.getState();
    recordTurns("s1", { title: "a", agentId: "a" }, [turn("t1")]);
    recordTurns("s1", { title: "a", agentId: "a" }, [turn("t1"), turn("t2")]);
    recordTurns("s1", { title: "a", agentId: "a" }, [turn("t1"), turn("t2"), turn("t3")]);

    expect(writes()).toBe(0);
    vi.advanceTimersByTime(500);
    expect(writes()).toBe(1);
    const raw = spy.mock.calls.find(([key]) => key === KEY)![1] as string;
    expect(JSON.parse(raw).state.sessions[0].turns).toHaveLength(3);
  });

  it("flushes the pending write when the page goes away", () => {
    const spy = vi.spyOn(localStorage, "setItem");
    useChatHistoryStore.getState().recordTurns("s1", { title: "a", agentId: "a" }, [turn("t1")]);
    window.dispatchEvent(new Event("pagehide"));
    const raw = spy.mock.calls.find(([key]) => key === KEY)?.[1] as string | undefined;
    expect(raw).toBeDefined();
    expect(JSON.parse(raw!).state.sessions[0].turns).toHaveLength(1);
  });

  it("still reads the existing persisted format", async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        state: {
          sessions: [
            {
              id: "kept",
              title: "Kept",
              agentId: "a",
              createdAt: new Date(0).toISOString(),
              updatedAt: new Date(0).toISOString(),
              turns: [turn("t1")],
            },
          ],
        },
        version: 1,
      }),
    );
    await useChatHistoryStore.persist.rehydrate();
    expect(useChatHistoryStore.getState().sessions.map((s) => s.id)).toEqual(["kept"]);
  });
});
