import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SessionComposer } from "./session-composer";
import { useSessionReplyStore } from "@/lib/stores/session-reply-store";
import { useSelfImpulse } from "@/lib/stores/os-store";

/* The reply context is real drafting state: a chip above the field that names
   what is being answered, a dismiss that clears it, and a send that carries
   the quote in the message itself. A directive send keeps its anchored first
   line (/hands-off, /target) and keeps the chip instead of breaking the
   runtime's parser. */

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

function setup(mode: "chat" | "cowork" = "chat") {
  useSelfImpulse.setState({ composerMode: mode });
  const onSend = vi.fn();
  render(
    <SessionComposer
      agentId="local"
      onSetAgent={() => undefined}
      onSend={onSend}
      onStop={() => undefined}
      isStreaming={false}
    />,
  );
  const field = screen.getByLabelText("Message the session") as HTMLTextAreaElement;
  return { field, onSend };
}

function type(field: HTMLTextAreaElement, text: string) {
  fireEvent.change(field, { target: { value: text } });
}

function replyTo(author = "Nova", content = "the earlier answer") {
  act(() =>
    useSessionReplyStore.getState().setReply({
      turnId: "turn-1",
      author,
      content,
      taskId: "task-1",
    }),
  );
}

afterEach(() => {
  cleanup();
  useSessionReplyStore.getState().clearReply();
  useSelfImpulse.setState({ activeTask: null, composerMode: "chat" });
});

describe("session composer - reply context", () => {
  it("shows the replied-to message above the field and dismisses it", () => {
    setup();
    replyTo();
    const chip = screen.getByRole("group", { name: "Replying to Nova" });
    expect(chip.textContent).toContain("the earlier answer");

    fireEvent.click(screen.getByRole("button", { name: "Cancel reply" }));
    expect(useSessionReplyStore.getState().reply).toBeNull();
    expect(screen.queryByRole("group", { name: "Replying to Nova" })).toBeNull();
  });

  it("quotes the message into the sent text and clears the chip with the send", async () => {
    const { field, onSend } = setup();
    replyTo();
    type(field, "do it");
    fireEvent.keyDown(field, { key: "Enter" });

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const sent = onSend.mock.calls[0]![0] as string;
    expect(sent.startsWith("> In reply to Nova:")).toBe(true);
    expect(sent).toContain("> the earlier answer");
    expect(sent.endsWith("do it")).toBe(true);
    expect(useSessionReplyStore.getState().reply).toBeNull();
  });

  it("keeps the chip and the anchored first line for a directive send", async () => {
    /* /hands-off is a hands-off run; the Work engine is the one that allows it */
    const { field, onSend } = setup("cowork");
    replyTo();
    type(field, "/hands-off clean the inbox");
    fireEvent.keyDown(field, { key: "Enter" });

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const sent = onSend.mock.calls[0]![0] as string;
    expect(sent.startsWith("/hands-off clean the inbox")).toBe(true);
    expect(sent).not.toContain("In reply to");
    expect(useSessionReplyStore.getState().reply).not.toBeNull();
  });

  it("keeps a hands-off directive in the field in Home instead of sending an error", async () => {
    const { field, onSend } = setup("chat");
    replyTo();
    type(field, "/hands-off clean the inbox");
    fireEvent.keyDown(field, { key: "Enter" });

    await waitFor(() => expect(onSend).not.toHaveBeenCalled());
    expect(field.value).toBe("/hands-off clean the inbox");
  });
});
