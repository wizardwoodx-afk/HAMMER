import { followTaskViaBridge, LEFT_CHAT } from "./chat-transport";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { streamChatViaBridge } from "./chat-transport";

type WindowWithBridge = { selfimpulse?: unknown };
const TASK_KEY = "selfimpulse.chat.taskId";

beforeEach(() => {
  window.localStorage.setItem(TASK_KEY, "task-stored");
});

afterEach(() => {
  delete (window as unknown as WindowWithBridge).selfimpulse;
  window.localStorage.clear();
});

/** A minimal task record: the provenance test only reads model/usage/status. */
function taskRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: "task-1",
    title: "hello",
    objective: "hello",
    mode: "chat",
    status: "done",
    permissionMode: "manual",
    folders: [],
    messages: [],
    steps: [],
    plan: [],
    artifacts: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

/** One settled turn's `done` event, as the receipt really received it. */
function doneEvent(onEvent: ReturnType<typeof vi.fn>) {
  return onEvent.mock.calls
    .map(([event]) => event as { type: string; usage?: { model?: string } })
    .find((event) => event.type === "done");
}

describe("streamChatViaBridge provenance", () => {
  it("omits the model instead of naming the product when the task stored none", async () => {
    let listener:
      | ((event: { type: string; taskId?: string; status?: string }) => void)
      | undefined;
    const onTaskEvent = vi.fn((cb: typeof listener) => {
      listener = cb;
      return () => undefined;
    });
    (window as unknown as WindowWithBridge).selfimpulse = {
      createTask: vi.fn(),
      getTask: vi.fn(async () => taskRecord({ model: undefined })),
      sendMessage: vi.fn(async () => undefined),
      onTaskEvent,
      stopTask: vi.fn(async () => undefined),
    };
    const onEvent = vi.fn();

    const pending = streamChatViaBridge(
      {
        agentId: "agent-local",
        taskId: "task-1",
        messages: [{ role: "user", content: "hello" }],
      },
      { onEvent },
    );
    await vi.waitFor(() => expect(onTaskEvent).toHaveBeenCalled());
    listener?.({ type: "status", taskId: "task-1", status: "done" });
    await pending;

    const done = doneEvent(onEvent);
    expect(done).toBeDefined();
    expect(done?.usage?.model).toBe("");
    expect(done?.usage?.model).not.toBe("selfimpulse");
  });

  it("keeps a real stored model in the receipt", async () => {
    let listener:
      | ((event: { type: string; taskId?: string; status?: string }) => void)
      | undefined;
    const onTaskEvent = vi.fn((cb: typeof listener) => {
      listener = cb;
      return () => undefined;
    });
    (window as unknown as WindowWithBridge).selfimpulse = {
      createTask: vi.fn(),
      getTask: vi.fn(async () => taskRecord({ model: "some-model" })),
      sendMessage: vi.fn(async () => undefined),
      onTaskEvent,
      stopTask: vi.fn(async () => undefined),
    };
    const onEvent = vi.fn();

    const pending = streamChatViaBridge(
      {
        agentId: "agent-local",
        taskId: "task-1",
        messages: [{ role: "user", content: "hello" }],
      },
      { onEvent },
    );
    await vi.waitFor(() => expect(onTaskEvent).toHaveBeenCalled());
    listener?.({ type: "status", taskId: "task-1", status: "done" });
    await pending;

    expect(doneEvent(onEvent)?.usage?.model).toBe("some-model");
  });
});

describe("streamChatViaBridge detaching", () => {
  it("does not stop the backend run when the view unsubscribes", async () => {
    const stopTask = vi.fn(async () => undefined);
    const onTaskEvent = vi.fn(() => () => undefined);
    (window as unknown as WindowWithBridge).selfimpulse = {
      createTask: vi.fn(),
      getTask: vi.fn(async () => taskRecord({ status: "running" })),
      sendMessage: vi.fn(async () => undefined),
      onTaskEvent,
      stopTask,
    };
    const controller = new AbortController();
    const pending = streamChatViaBridge(
      {
        agentId: "agent-local",
        taskId: "task-1",
        messages: [{ role: "user", content: "hello" }],
      },
      { onEvent: vi.fn(), signal: controller.signal },
    );
    await vi.waitFor(() => expect(onTaskEvent).toHaveBeenCalled());
    controller.abort(LEFT_CHAT);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(stopTask).not.toHaveBeenCalled();
  });
});

describe("streamChatViaBridge task resolution", () => {
  it("fails loudly instead of silently forking the stored conversation when it cannot be read", async () => {
    const createTask = vi.fn(async () => ({ id: "task-new" }));
    const getTask = vi.fn(async () => {
      throw new Error("task store offline");
    });
    (window as unknown as WindowWithBridge).selfimpulse = {
      createTask,
      getTask,
      sendMessage: vi.fn(async () => undefined),
      onTaskEvent: vi.fn(() => () => undefined),
    };
    const onEvent = vi.fn();

    await expect(
      streamChatViaBridge(
        { agentId: "agent", messages: [{ role: "user", content: "continue please" }] },
        { onEvent },
      ),
    ).rejects.toThrow(/Could not reopen the previous conversation.*task store offline/);

    /* the conversation was NOT forked into a new task */
    expect(createTask).not.toHaveBeenCalled();
    expect(onEvent).not.toHaveBeenCalled();
    /* the stored link is kept so a retry reopens the same conversation */
    expect(window.localStorage.getItem(TASK_KEY)).toBe("task-stored");
  });

  it("starts a new task when the stored link is genuinely gone", async () => {
    const createTask = vi.fn(async () => ({
      id: "task-new",
      mode: "chat",
      providerId: null,
      model: null,
    }));
    const getTask = vi.fn(async () => null);
    (window as unknown as WindowWithBridge).selfimpulse = {
      createTask,
      getTask,
      sendMessage: vi.fn(async () => {
        throw new Error("send failed");
      }),
      onTaskEvent: vi.fn(() => () => undefined),
    };
    const onTaskId = vi.fn();

    await streamChatViaBridge(
      { agentId: "agent", messages: [{ role: "user", content: "new question" }] },
      { onEvent: vi.fn(), onTaskId },
    );

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(onTaskId).toHaveBeenCalledWith("task-new");
    expect(window.localStorage.getItem(TASK_KEY)).toBe("task-new");
  });
});

describe("leaving and joining a running chat", () => {
  function install(status: string) {
    let current = status;
    let listener: ((event: Record<string, unknown>) => void) | undefined;
    const api = {
      createTask: vi.fn(),
      getTask: vi.fn(async () => ({ ...taskRecord({}), status: current })),
      sendMessage: vi.fn(async () => undefined),
      onTaskEvent: vi.fn((cb: typeof listener) => {
        listener = cb;
        return () => {
          listener = undefined;
        };
      }),
      stopTask: vi.fn(async () => undefined),
    };
    (window as unknown as WindowWithBridge).selfimpulse = api as never;
    return {
      api,
      push: (event: Record<string, unknown>) => listener?.(event),
      listening: () => listener !== undefined,
      set: (next: string) => {
        current = next;
      },
    };
  }

  it("leaves the run alone when the person walks away", async () => {
    const world = install("running");
    const controller = new AbortController();
    const pending = followTaskViaBridge("task-1", {
      onEvent: vi.fn(),
      signal: controller.signal,
    }).catch((err: unknown) => err);
    await vi.waitFor(() => expect(world.listening()).toBe(true));
    controller.abort(LEFT_CHAT);
    await pending;
    expect(world.listening()).toBe(false);
    expect(world.api.stopTask).not.toHaveBeenCalled();
  });

  it("stops the run when the person presses stop", async () => {
    const world = install("running");
    const controller = new AbortController();
    const pending = followTaskViaBridge("task-1", {
      onEvent: vi.fn(),
      signal: controller.signal,
    }).catch((err: unknown) => err);
    await vi.waitFor(() => expect(world.listening()).toBe(true));
    controller.abort();
    await pending;
    expect(world.api.stopTask).toHaveBeenCalledWith("task-1");
  });

  it("still delivers a message sent just before leaving", async () => {
    const world = install("draft");
    const controller = new AbortController();
    controller.abort(LEFT_CHAT);
    await streamChatViaBridge(
      { agentId: "a", taskId: "task-1", messages: [{ role: "user", content: "hello" }] },
      { onEvent: vi.fn(), signal: controller.signal },
    ).catch(() => undefined);
    await vi.waitFor(() => expect(world.api.sendMessage).toHaveBeenCalledTimes(1));
    expect(world.api.stopTask).not.toHaveBeenCalled();
  });

  it("joins without starting anything, and ends when the run ends", async () => {
    const world = install("running");
    const onEvent = vi.fn();
    const pending = followTaskViaBridge("task-1", { onEvent });
    await vi.waitFor(() => expect(world.listening()).toBe(true));
    world.push({ type: "delta", taskId: "task-1", delta: "Hi" });
    world.set("done");
    world.push({ type: "status", taskId: "task-1", status: "done" });
    await pending;
    expect(onEvent).toHaveBeenCalledWith({ type: "delta", text: "Hi" });
    expect(doneEvent(onEvent)).toBeDefined();
    expect(world.api.sendMessage).not.toHaveBeenCalled();
  });

  it("settles at once when the run ended before we joined", async () => {
    install("done");
    const onEvent = vi.fn();
    await followTaskViaBridge("task-1", { onEvent });
    expect(doneEvent(onEvent)).toBeDefined();
  });
});
