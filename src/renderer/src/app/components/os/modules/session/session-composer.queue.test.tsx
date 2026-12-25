import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionComposer } from "./session-composer";
import { LiveStrip, type IslandView } from "./live-strip";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { INTERRUPT_ARM_MS } from "./use-interrupt-arm";

/* Render motion elements as plain DOM: this suite asserts the composer's key
 * paths, and happy-dom's animation stub rejects on cancel at unmount. */
vi.mock("framer-motion", async () => {
  const { createElement } = await import("react");
  const motion = new Proxy(
    {},
    {
      get:
        (_target, tag: string) =>
        ({ children, ...props }: Record<string, unknown> & { children?: unknown }) => {
          const { initial, animate, exit, transition, layout, whileTap, whileHover, ...rest } = props;
          void initial;
          void animate;
          void exit;
          void transition;
          void layout;
          void whileTap;
          void whileHover;
          return createElement(
            tag as keyof React.JSX.IntrinsicElements,
            rest as React.HTMLAttributes<HTMLElement>,
            children as React.ReactNode,
          );
        },
    },
  );
  return {
    motion,
    AnimatePresence: ({ children }: { children?: unknown }) => children,
    MotionConfig: ({ children }: { children?: unknown }) => children,
    useReducedMotion: () => false,
  };
});

type Bridge = {
  steerTask: ReturnType<typeof vi.fn>;
};

function installBridge(): Bridge {
  const bridge: Bridge = { steerTask: vi.fn(async () => ({})) };
  (window as unknown as { selfimpulse: Bridge }).selfimpulse = bridge;
  return bridge;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: Bridge }).selfimpulse;
  useSelfImpulse.setState({ activeTask: null, composerMode: "chat" });
  vi.useRealTimers();
});

function setup(props: Partial<Parameters<typeof SessionComposer>[0]> = {}) {
  const onSend = vi.fn();
  const onStop = vi.fn();
  const onCancelSteer = vi.fn();
  const surface = (isStreaming: boolean) => (
    <SessionComposer
      agentId="local"
      onSetAgent={() => undefined}
      onSend={onSend}
      onStop={onStop}
      onCancelSteer={onCancelSteer}
      {...props}
      isStreaming={isStreaming}
    />
  );
  const view = render(surface(true));
  const field = screen.getByLabelText("Message the session") as HTMLTextAreaElement;
  return {
    field,
    onSend,
    onStop,
    onCancelSteer,
    setStreaming: (isStreaming: boolean) => view.rerender(surface(isStreaming)),
  };
}

function type(field: HTMLTextAreaElement, text: string) {
  fireEvent.change(field, { target: { value: text } });
}

describe("session composer - steer stays the default, queue is the held alternative", () => {
  it("Enter while replying steers the running turn through the bridge", async () => {
    const bridge = installBridge();
    useSelfImpulse.setState({
      activeTask: { id: "task_1", mode: "chat", providerId: null, model: null },
    });
    const { field } = setup();
    type(field, "go left");
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(bridge.steerTask).toHaveBeenCalledTimes(1));
    expect(bridge.steerTask.mock.calls[0]![0]).toMatchObject({
      taskId: "task_1",
      text: "go left",
    });
  });

  it("Ctrl+Enter while replying holds the draft in the dock instead", () => {
    const bridge = installBridge();
    useSelfImpulse.setState({
      activeTask: { id: "task_1", mode: "chat", providerId: null, model: null },
    });
    const { field, onSend } = setup();
    type(field, "later please");
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    expect(bridge.steerTask).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Queued prompts" }).textContent).toContain(
      "later please",
    );
    expect(field.value).toBe("");
  });

  it("Ctrl+Enter with an empty draft holds nothing", () => {
    setup();
    const field = screen.getByLabelText("Message the session");
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    expect(screen.queryByRole("region", { name: "Queued prompts" })).toBeNull();
  });

  it("delivers the held prompt through the send path when the turn settles", () => {
    const { field, onSend, setStreaming } = setup();
    type(field, "next task");
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    act(() => setStreaming(false));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0]![0]).toBe("next task");
    expect(screen.queryByRole("region", { name: "Queued prompts" })).toBeNull();
  });

  it("a manual Stop parks the queue instead of starting it", () => {
    const { field, onSend, onStop, setStreaming } = setup();
    type(field, "held for later");
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Stop the stream" }));
    expect(onStop).toHaveBeenCalledTimes(1);
    act(() => setStreaming(false));
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Queued prompts" })).toBeTruthy();
  });
});

describe("session composer - the two-press interrupt", () => {
  it("arms on the first Escape, interrupts on the second", () => {
    const { field, onStop } = setup();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onStop).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("Press Esc again");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("takes the held prompt back into the field when it interrupts", () => {
    const { field, onStop } = setup();
    type(field, "hold this thought");
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    expect(screen.getByRole("region", { name: "Queued prompts" })).toBeTruthy();

    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(field.value).toBe("hold this thought");
    expect(screen.queryByRole("region", { name: "Queued prompts" })).toBeNull();
  });

  it("keeps a live draft above the prompt it takes back", () => {
    const { field } = setup();
    type(field, "queued text");
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    type(field, "draft in progress");

    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field.value).toBe("draft in progress\n\nqueued text");
  });

  it("takes a running steer back when no held prompt exists", () => {
    const { field, onCancelSteer } = setup({
      pendingSteers: [{ id: "msg_steer", content: "steer words" }],
    });
    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onCancelSteer).toHaveBeenCalledWith("msg_steer");
    expect(field.value).toBe("steer words");
  });

  it("the arm expires so a stray Escape never primes the next one", () => {
    vi.useFakeTimers();
    const { field, onStop } = setup();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.getByRole("status")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(INTERRUPT_ARM_MS);
    });
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onStop).not.toHaveBeenCalled();
  });

  it("retires the arm when the turn settles on its own", () => {
    const { field, setStreaming } = setup();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.getByRole("status")).toBeTruthy();
    act(() => setStreaming(false));
    expect(screen.queryByRole("status")).toBeNull();
  });
});

/** the one face of the key that is showing */
const shown = (key: HTMLElement): string =>
  [...key.children].filter((el) => !el.hasAttribute("data-off")).map((el) => el.tagName.toLowerCase()).join(" ");

describe("session composer - submit key states", () => {
  it("idle: the plain send arrow, named Send", () => {
    const { setStreaming } = setup();
    act(() => setStreaming(false));
    const send = screen.getByRole("button", { name: "Send" });
    expect(send.getAttribute("data-state")).toBe("send");
    expect(shown(send)).toBe("svg");
    expect(screen.queryByRole("button", { name: "Steer now" })).toBeNull();
    /* no run, no stop square */
    expect(screen.queryByRole("button", { name: "Stop the stream" })).toBeNull();
  });

  it("running with an empty field: Stop is the primary, no Steer button", () => {
    setup();
    const stop = screen.getByRole("button", { name: "Stop the stream" });
    expect(stop.getAttribute("data-state")).toBe("stop");
    expect(shown(stop)).toBe("svg");
    expect(screen.queryByRole("button", { name: "Steer now" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  it("running with a draft: the Steer pill, and no second stop control", () => {
    const { field } = setup();
    type(field, "go left");
    const steer = screen.getByRole("button", { name: "Steer now" });
    expect(steer.getAttribute("data-state")).toBe("steer");
    expect(steer.textContent).toBe("Steer now");
    expect(shown(steer)).toBe("span");
    expect(screen.queryByRole("button", { name: "Stop the stream" })).toBeNull();
  });

  it("the stop primary is a never-disabled, keyboard-labelled control", () => {
    const { onStop } = setup();
    const stop = screen.getByRole("button", { name: "Stop the stream" });
    expect(stop.getAttribute("data-state")).toBe("stop");
    expect(stop.getAttribute("aria-keyshortcuts")).toBe("Escape");
    expect((stop as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("the running whisper is one calm line naming only the relevant keys", () => {
    const { field } = setup();
    /* empty field during a run: the only live key is the stop */
    const hint = () => document.querySelector("[data-composer-hint]")!;
    expect(hint().textContent).toBe("Esc twice stops it");

    type(field, "a draft to steer");
    expect(hint().textContent).toBe("Ctrl and Enter sends it afterwards");
    /* one line, no stacked key boxes */
    expect(hint().textContent).not.toContain("\n");
    expect(hint().querySelectorAll("kbd").length).toBe(0);
  });

  it("never blocks the field while a turn runs: typing and the primary stay live", () => {
    const { field } = setup();
    expect(field.disabled).toBe(false);
    expect(field.placeholder).toBe("Continue this task…");
    type(field, "a steer typed mid-run");
    expect(field.value).toBe("a steer typed mid-run");
    expect((screen.getByRole("button", { name: "Steer now" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});

describe("session composer - completion popup anchoring", () => {
  it("portals the slash popup to the body, as wide as the composer and sitting on it", async () => {
    const user = userEvent.setup();
    const rect = {
      x: 100,
      y: 600,
      top: 600,
      left: 100,
      right: 900,
      bottom: 700,
      width: 800,
      height: 100,
      toJSON: () => ({}),
    } as DOMRect;
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(rect);
    try {
      const { field } = setup();
      await user.type(field, "/pl");

      const layer = document.body.querySelector<HTMLElement>(
        '[data-popup-anchor="composer"]',
      );
      expect(layer).toBeTruthy();
      /* the portal is a body child, not a descendant of the composer */
      expect(layer!.parentElement).toBe(document.body);
      expect(layer!.style.left).toBe("100px");
      expect(layer!.style.width).toBe("800px");
      expect(layer!.style.bottom).toBe(`${window.innerHeight - rect.top + 8}px`);

      const listbox = screen.getByRole("listbox", { name: "Slash commands" });
      expect(layer!.contains(listbox)).toBe(true);
      expect(screen.getByRole("option", { name: /\/plan/ })).toBeTruthy();
    } finally {
      rectSpy.mockRestore();
    }
  });
});

/* The row under the field, and what it leaves out: counts and goals belong to
   the live pill above, which is the only place that announces them. */

const ISLAND_VIEW: IslandView = {
  goal: false,
  subagents: 0,
  shells: 0,
  files: 0,
  added: 0,
  removed: 0,
  clock: null,
};

function renderComposer(props: Partial<React.ComponentProps<typeof SessionComposer>> = {}) {
  return render(
    <SessionComposer
      agentId="local"
      onSetAgent={() => undefined}
      onSend={() => undefined}
      onStop={() => undefined}
      isStreaming
      {...props}
    />,
  );
}

describe("the row under the field", () => {
  it("carries the toolbar inside the composer, with files and tools behind one key", () => {
    /* Goal is a hands-off run, offered by the Work engine only */
    useSelfImpulse.setState({ composerMode: "cowork" });
    renderComposer({ isStreaming: false });
    const field = screen.getByLabelText("Message the session").closest("[aria-busy]")!;
    const send = screen.getByRole("button", { name: "Send" });
    expect(field.contains(send)).toBe(true);
    /* one key for all of it: files, then ways of working */
    fireEvent.click(screen.getByRole("button", { name: "Add files, tools and more" }));
    for (const name of [/Add file/, /Work in a folder/, /Goal/, /Forge/]) expect(screen.getByRole("menuitem", { name })).toBeTruthy();
  });

  it("the composer area carries exactly one live status region", () => {
    render(
      <>
        <LiveStrip
          pinned
          statusVisible
          statusText="Thinking"
          isStreaming
          view={ISLAND_VIEW}
          monitorOpen={false}
          onPressMonitor={() => undefined}
          runs={[]}
          onOpenRun={() => undefined}
          onJumpToLatest={() => undefined}
        />
        <SessionComposer
          agentId="local"
          onSetAgent={() => undefined}
          onSend={() => undefined}
          onStop={() => undefined}
          isStreaming
        />
      </>,
    );
    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]!.textContent).toBe("Thinking");
  });
});
