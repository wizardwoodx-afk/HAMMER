import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Task } from "@shared/types";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import { useMessageReactionsStore } from "@/lib/stores/message-reactions-store";
import { forgetReactionSet, useReactionSetStore } from "@/lib/stores/reaction-set-store";
import { useSessionReplyStore } from "@/lib/stores/session-reply-store";
import { DEFAULT_QUICK_REACTIONS, DEFAULT_REACTION_SET } from "@shared/reactionSet";
import { MessageActionsMenu } from "./message-actions";
import type { LiveTurn } from "./use-live-session";

/* The per-message menu is a promise machine: every enabled row must reach a
   real mechanism, every disabled row must say why, and the two destructive
   verbs (delete, and the reaction toggle) must confirm or persist before the
   UI claims anything. The bridge is mocked at the preload boundary - that is
   the honest seam: the component is exercised exactly as the app calls it. */

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@/lib/orbit-toast", () => ({
  toast: Object.assign(vi.fn(), {
    success: toastSuccess,
    error: toastError,
    message: vi.fn(),
  }),
}));

type Bridge = Record<string, unknown>;
type WindowWithBridge = { selfimpulse?: unknown };

function installBridge(bridge: Bridge): Bridge {
  (window as unknown as WindowWithBridge).selfimpulse = bridge;
  return bridge;
}

const writeText = vi.fn().mockResolvedValue(undefined);

/** userEvent.setup() installs its own clipboard stub, so the mock must be
    installed after the last setup() call (i.e. after the menu is opened). */
function installClipboard(): void {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
}

beforeEach(() => {
  useSelfImpulse.setState({ activeSessionId: "session-a" });
  useSessionListStore.setState({ pinned: {}, unread: {} });
  useMessageReactionsStore.getState().forget();
  useSessionReplyStore.getState().clearReply();
  forgetReactionSet();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as WindowWithBridge).selfimpulse;
  useSelfImpulse.setState({ activeSessionId: null });
  useSessionListStore.setState({ pinned: {}, unread: {} });
  useMessageReactionsStore.getState().forget();
  useSessionReplyStore.getState().clearReply();
  forgetReactionSet();
  writeText.mockClear();
  toastSuccess.mockReset();
  toastError.mockReset();
});

function turn(patch: Partial<LiveTurn> = {}): LiveTurn {
  return {
    id: "msg-1",
    role: "agent",
    agentId: "local",
    content: "the answer",
    startedAt: new Date(0).toISOString(),
    durationMs: 10,
    ...patch,
  };
}

function taskWith(messages: Task["messages"]): Task {
  return {
    id: "task-1",
    title: "Session",
    objective: "",
    mode: "chat",
    status: "running",
    permissionMode: "manual",
    messages,
    steps: [],
    plan: [],
    artifacts: [],
    folders: [],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  } as unknown as Task;
}

function renderMenu(props: Partial<Parameters<typeof MessageActionsMenu>[0]> = {}) {
  return render(
    <MessageActionsMenu
      turn={turn()}
      authorName="Nova"
      taskId="task-1"
      {...props}
    />,
  );
}

async function openMenu(): Promise<void> {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Message actions" }));
  await screen.findByRole("menu");
}

/** Activate a menu row the way a keyboard does: Radix selects on Enter/Space
    (pointer selection is not reliable under happy-dom's synthetic events). */
function choose(name: string | RegExp): void {
  fireEvent.keyDown(screen.getByRole("menuitem", { name }), { key: "Enter" });
}

describe("MessageActionsMenu - the menu itself", () => {
  it("has a named trigger and opens the full grouped vocabulary", async () => {
    installBridge({});
    renderMenu();
    await openMenu();
    for (const name of [
      /^Reply/,
      /^Copy message/,
      /^React/,
      /^Read aloud/,
      /^Mark helpful/,
      /^Mark not helpful/,
      /^Pin/,
      /^Branch from here/,
      /^Mark as (unread|read)/,
      /^Copy as quote/,
      /^Download as/,
      /^Delete/,
    ]) {
      expect(screen.getByRole("menuitem", { name })).toBeTruthy();
    }
    expect(screen.getAllByRole("separator").length).toBe(4);
  });

  it("copies the message text and toasts the real outcome", async () => {
    installBridge({});
    renderMenu();
    await openMenu();
    installClipboard();
    choose("Copy message");
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("the answer"));
    expect(toastSuccess).toHaveBeenCalledWith("Message copied");
  });

  it("replies through the reply store and asks the composer for focus", async () => {
    installBridge({});
    const focus = vi.fn();
    window.addEventListener("selfimpulse:focus-composer", focus);
    renderMenu();
    await openMenu();
    choose("Reply");
    expect(useSessionReplyStore.getState().reply).toMatchObject({
      turnId: "msg-1",
      author: "Nova",
      content: "the answer",
      taskId: "task-1",
    });
    expect(focus).toHaveBeenCalledTimes(1);
    window.removeEventListener("selfimpulse:focus-composer", focus);
  });

  it("pins and marks the open session unread in the session list store", async () => {
    installBridge({});
    renderMenu();
    await openMenu();
    choose(/^Pin/);
    expect(useSessionListStore.getState().pinned["session-a"]).toBe(true);
    await openMenu();
    expect(screen.getByRole("menuitem", { name: /Unpin/ })).toBeTruthy();

    choose(/^Mark as unread/);
    expect(useSessionListStore.getState().unread["session-a"]).toBe(true);
    await openMenu();
    expect(screen.getByRole("menuitem", { name: /Mark as read/ })).toBeTruthy();
  });

  it("branches from this message through the real task bridge", async () => {
    const branchTask = vi.fn(async () => ({ id: "task-2", title: "Continued from here" }));
    installBridge({ branchTask });
    renderMenu();
    await openMenu();
    choose("Branch from here");
    await waitFor(() =>
      expect(branchTask).toHaveBeenCalledWith({
        taskId: "task-1",
        fromMessageId: "msg-1",
      }),
    );
    expect(toastSuccess).toHaveBeenCalledWith(
      "Branched from here",
      expect.objectContaining({ description: expect.stringContaining("Continued from here") }),
    );
  });

  it("reads the message aloud through the speech bridge, and reports a refusal instead of swallowing it", async () => {
    const speak = vi.fn(async () => ({ ok: true as const }));
    installBridge({ proceeder: { speak } });
    renderMenu();
    await openMenu();
    choose("Read aloud");
    expect(speak).toHaveBeenCalledWith("the answer");

    speak.mockRejectedValueOnce(new Error("Text-to-speech is not wired"));
    await openMenu();
    choose("Read aloud");
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Read aloud failed",
        expect.objectContaining({ description: "Text-to-speech is not wired" }),
      ),
    );
  });
});

describe("MessageActionsMenu - reactions", () => {
  it("persists the picked reaction and renders the backend's row", async () => {
    const reactToMessage = vi.fn(async () =>
      taskWith([
        {
          id: "msg-1",
          role: "assistant",
          content: "the answer",
          createdAt: "x",
          reactions: ["🚀"],
          reactionAuthors: { "🚀": "user" },
        },
      ]),
    );
    installBridge({ reactToMessage });
    renderMenu();
    await openMenu();
    /* the submenu opens on hover (Radix's own keyboard path is ArrowRight) */
    const user = userEvent.setup();
    await user.hover(screen.getByRole("menuitem", { name: /^React/ }));
    fireEvent.keyDown(await screen.findByRole("menuitem", { name: "More reactions" }), {
      key: "Enter",
    });
    fireEvent.keyDown(await screen.findByRole("menuitem", { name: "React with Shipped" }), {
      key: "Enter",
    });
    await waitFor(() =>
      expect(reactToMessage).toHaveBeenCalledWith({
        taskId: "task-1",
        messageId: "msg-1",
        emoji: "🚀",
      }),
    );
    expect(
      await screen.findByRole("button", { name: "Remove Shipped reaction" }),
    ).toBeTruthy();
  });

  it("shows exactly the quick five in the main row, with the library behind the expander", async () => {
    installBridge({ reactToMessage: vi.fn() });
    renderMenu();
    await openMenu();
    await userEvent.setup().hover(screen.getByRole("menuitem", { name: /^React/ }));
    await screen.findByRole("menuitem", { name: "React with Like" });

    const quickGroup = document.querySelector(
      '[data-slot="dropdown-menu-sub-content"] [role="group"][aria-label="Quick reactions"]',
    ) as HTMLElement;
    /* five reactions + the expander + the editor's door */
    expect(quickGroup.querySelectorAll('[role="menuitem"]')).toHaveLength(7);
    expect(document.querySelector('[aria-label="All reactions"]')).toBeNull();

    fireEvent.keyDown(screen.getByRole("menuitem", { name: "More reactions" }), {
      key: "Enter",
    });
    const library = await screen.findByRole("group", { name: "All reactions" });
    /* wrap, never a fixed grid: the same component takes 2 or 20 reactions */
    expect(library.className).toContain("flex-wrap");
    expect(library.className).not.toContain("grid-cols");
    expect(library.querySelectorAll('[role="menuitem"]')).toHaveLength(13);
  });

  it("renders an agent's reaction with the agent marker, restored from the task", async () => {
    installBridge({
      getTask: vi.fn(async () =>
        taskWith([
          {
            id: "msg-1",
            role: "assistant",
            content: "the answer",
            createdAt: "x",
            reactions: ["✅"],
            reactionAuthors: { "✅": "agent" },
          },
        ]),
      ),
    });
    renderMenu();
    const chip = await screen.findByRole("button", {
      name: "Remove Done reaction from the agent",
    });
    expect(chip.getAttribute("title")).toContain("from the agent");
  });

  it("does not claim a reaction when the bridge refuses it", async () => {
    installBridge({
      reactToMessage: vi.fn(async () => {
        throw new Error("Task not found.");
      }),
    });
    renderMenu();
    await openMenu();
    const user = userEvent.setup();
    await user.hover(screen.getByRole("menuitem", { name: /^React/ }));
    fireEvent.keyDown(await screen.findByRole("menuitem", { name: "More reactions" }), {
      key: "Enter",
    });
    fireEvent.keyDown(await screen.findByRole("menuitem", { name: "React with Done" }), {
      key: "Enter",
    });
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Reaction not saved", {
        description: "Task not found.",
      }),
    );
    expect(screen.queryByRole("button", { name: /Remove .* reaction/ })).toBeNull();
  });
});

describe("MessageActionsMenu - rating", () => {
  it("rates an agent reply through rateMessage and reflects the backend vote", async () => {
    const rateMessage = vi.fn(async () =>
      taskWith([
        {
          id: "msg-1",
          role: "assistant",
          content: "the answer",
          createdAt: "x",
          feedback: { vote: "up", at: "2026-01-01T00:00:00Z" },
        },
      ]),
    );
    installBridge({ rateMessage });
    renderMenu();
    await openMenu();
    choose("Mark helpful");
    await waitFor(() =>
      expect(rateMessage).toHaveBeenCalledWith({
        taskId: "task-1",
        messageId: "msg-1",
        vote: "up",
      }),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Marked helpful");
    await openMenu();
    expect(screen.getByRole("menuitem", { name: "Helpful" })).toBeTruthy();
  });

  it("is unavailable on a message that is not saved yet", async () => {
    installBridge({ rateMessage: vi.fn() });
    renderMenu({ turn: turn({ id: "lu-local" }) });
    await openMenu();
    const row = screen.getByRole("menuitem", { name: /^Mark helpful/ });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.textContent).toContain("not saved to the session yet");
  });
});

describe("MessageActionsMenu - delete", () => {
  it("confirms first: Cancel keeps the message and calls nothing", async () => {
    const deleteMessage = vi.fn();
    installBridge({ deleteMessage });
    renderMenu();
    await openMenu();
    choose("Delete message permanently");
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: "Keep it" }));
    expect(deleteMessage).not.toHaveBeenCalled();
  });

  it("deletes through the bridge on confirm and removes the row", async () => {
    const deleteMessage = vi.fn(async () => taskWith([]));
    const onDeleted = vi.fn();
    installBridge({ deleteMessage });
    renderMenu({ onDeleted });
    await openMenu();
    choose("Delete message permanently");
    await userEvent.setup().click(
      await screen.findByRole("button", { name: "Delete" }),
    );
    await waitFor(() =>
      expect(deleteMessage).toHaveBeenCalledWith({
        taskId: "task-1",
        messageId: "msg-1",
      }),
    );
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(toastSuccess).toHaveBeenCalledWith("Message deleted");
  });
});

describe("MessageActionsMenu - the personal reaction set", () => {
  function installReactionBridge(initial: { reactions: string[]; quick: string[] }) {
    let current = {
      reactions: [...initial.reactions],
      quick: [...initial.quick],
    };
    const save = vi.fn(async (next: { reactions: string[]; quick: string[] }) => {
      current = { reactions: [...next.reactions], quick: [...next.quick] };
      return { reactions: [...current.reactions], quick: [...current.quick] };
    });
    installBridge({
      reactToMessage: vi.fn(),
      reactionSet: {
        get: vi.fn(async () => ({
          reactions: [...current.reactions],
          quick: [...current.quick],
        })),
        save,
      },
    });
    return { save };
  }

  const defaults = {
    reactions: [...DEFAULT_REACTION_SET],
    quick: [...DEFAULT_QUICK_REACTIONS],
  };

  async function openSetEditor(): Promise<HTMLElement> {
    await openMenu();
    await userEvent.setup().hover(screen.getByRole("menuitem", { name: /^React/ }));
    const add = await screen.findByRole("menuitem", { name: "Add or edit reactions" });
    fireEvent.keyDown(add, { key: "Enter" });
    return screen.findByLabelText("Add an emoji");
  }

  it("promotes a custom emoji into the quick row (replacing the last slot) and persists it", async () => {
    const bridge = installReactionBridge(defaults);
    renderMenu();
    const input = await openSetEditor();
    const user = userEvent.setup();
    fireEvent.change(input, { target: { value: "🦄" } });
    await user.click(screen.getByRole("button", { name: "Add emoji" }));
    await waitFor(() =>
      expect(bridge.save).toHaveBeenLastCalledWith({
        reactions: [...DEFAULT_REACTION_SET, "🦄"],
        quick: defaults.quick,
      }),
    );

    await user.click(screen.getByRole("button", { name: "Promote 🦄 into the quick row" }));
    const expectedQuick = [...DEFAULT_QUICK_REACTIONS.slice(0, 4), "🦄"];
    await waitFor(() =>
      expect(bridge.save).toHaveBeenLastCalledWith({
        reactions: [...DEFAULT_REACTION_SET, "🦄"],
        quick: expectedQuick,
      }),
    );
    /* exactly five: the row replaced its last slot, never grew */
    const quickList = screen.getByRole("list", { name: "Quick row reactions" });
    expect(quickList.querySelectorAll("li")).toHaveLength(5);

    await user.click(screen.getByRole("button", { name: "Done" }));
    await openMenu();
    await user.hover(screen.getByRole("menuitem", { name: /^React/ }));
    expect(await screen.findByRole("menuitem", { name: "React with 🦄" })).toBeTruthy();
  });

  it("demotes a quick reaction back into the full picker", async () => {
    installReactionBridge(defaults);
    renderMenu();
    await openSetEditor();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Remove Like from the quick row" }));
    await waitFor(() =>
      expect(useReactionSetStore.getState().quick).not.toContain("👍"),
    );
    await user.click(screen.getByRole("button", { name: "Done" }));

    await openMenu();
    await user.hover(screen.getByRole("menuitem", { name: /^React/ }));
    await screen.findByRole("menuitem", { name: "React with Dislike" });
    expect(screen.queryByRole("menuitem", { name: "React with Like" })).toBeNull();

    fireEvent.keyDown(screen.getByRole("menuitem", { name: "More reactions" }), {
      key: "Enter",
    });
    const library = await screen.findByRole("group", { name: "All reactions" });
    expect(
      [...library.querySelectorAll('[role="menuitem"]')].some(
        (cell) => cell.getAttribute("aria-label") === "React with Like",
      ),
    ).toBe(true);
  });

  it("reorders the quick row and resets both rows to the defaults", async () => {
    const bridge = installReactionBridge(defaults);
    renderMenu();
    await openSetEditor();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Move Dislike left in the quick row" }));
    await waitFor(() =>
      expect(bridge.save).toHaveBeenLastCalledWith({
        reactions: [...DEFAULT_REACTION_SET],
        quick: ["👎", "👍", "❤️", "😂", "🎉"],
      }),
    );

    await user.click(screen.getByRole("button", { name: "Reset to defaults" }));
    await waitFor(() => expect(bridge.save).toHaveBeenLastCalledWith(defaults));
  });

  it("refuses plain text in the editor with a visible reason", async () => {
    installReactionBridge(defaults);
    renderMenu();
    const input = await openSetEditor();
    fireEvent.change(input, { target: { value: "not an emoji" } });
    await userEvent.setup().click(screen.getByRole("button", { name: "Add emoji" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("one emoji");
  });

  it("refuses a second emoji pasted into one cell", async () => {
    installReactionBridge(defaults);
    renderMenu();
    const input = await openSetEditor();
    fireEvent.change(input, { target: { value: "🎉🚀" } });
    await userEvent.setup().click(screen.getByRole("button", { name: "Add emoji" }));
    expect((await screen.findByRole("alert")).textContent).toContain("one emoji");
  });
});

describe("MessageActionsMenu - unavailable rows say why", () => {
  it("disables the backend verbs with a spoken reason when the thread has no task", async () => {
    installBridge({});
    renderMenu({ taskId: undefined });
    await openMenu();
    const react = screen.getByRole("menuitem", { name: /React/ });
    expect(react.getAttribute("aria-disabled")).toBe("true");
    expect(react.textContent).toContain("unavailable: this thread is not linked to a saved session");
    const branch = screen.getByRole("menuitem", { name: /Branch from here/ });
    expect(branch.getAttribute("aria-disabled")).toBe("true");
  });

  it("disables speech with a spoken reason when the window has no speech bridge", async () => {
    installBridge({});
    renderMenu();
    await openMenu();
    const speak = screen.getByRole("menuitem", { name: /Read aloud/ });
    expect(speak.getAttribute("aria-disabled")).toBe("true");
    expect(speak.textContent).toContain("unavailable: speech is unavailable in this window");
  });

  it("keeps a streaming message's delete closed with a reason", async () => {
    installBridge({ deleteMessage: vi.fn() });
    renderMenu({ turn: turn({ streaming: true }) });
    await openMenu();
    const del = screen.getByRole("menuitem", { name: "Delete message permanently" });
    expect(del.getAttribute("aria-disabled")).toBe("true");
    expect(del.textContent).toContain("unavailable: wait for this turn to settle");
  });
});

describe("MessageActionsMenu - keyboard path", () => {
  it("reaches the trigger by Tab, opens with Enter, walks with arrows, and closes on Escape", async () => {
    installBridge({});
    renderMenu();
    const user = userEvent.setup();
    await user.tab();
    const trigger = screen.getByRole("button", { name: "Message actions" });
    expect(document.activeElement).toBe(trigger);
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("menu")).toBeTruthy();
    expect(document.activeElement?.textContent).toContain("Reply");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toContain("Copy message");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});
