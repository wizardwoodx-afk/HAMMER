import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SessionComposer } from "./session-composer";

/* Dropped files land as staged chips above the field, and removing one asks
   for confirmation before it leaves the message. */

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
  attachDroppedFiles: ReturnType<typeof vi.fn>;
};

function installBridge(): Bridge {
  const bridge: Bridge = {
    attachDroppedFiles: vi.fn(async () => [
      { id: "a1", name: "notes.txt", path: "D:/notes.txt", size: 12 },
    ]),
  };
  (window as unknown as { selfimpulse: Bridge }).selfimpulse = bridge;
  return bridge;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: Bridge }).selfimpulse;
});

describe("session composer - staged attachments", () => {
  it("drops a file onto the field as a chip and confirms before removing it", async () => {
    installBridge();
    render(
      <SessionComposer
        agentId="local"
        onSetAgent={() => undefined}
        onSend={() => undefined}
        onStop={() => undefined}
        isStreaming={false}
      />,
    );
    const box = screen.getByLabelText("Message the session").closest("[aria-busy]")!;
    const file = new File(["hello world"], "notes.txt", { type: "text/plain" });
    fireEvent.drop(box, {
      dataTransfer: { types: ["Files"], files: [file] },
    });

    const remove = await screen.findByRole("button", { name: "Remove notes.txt" });
    expect(screen.getByText("notes.txt")).toBeTruthy();

    /* first press only opens the confirmation; keeping the file leaves it staged */
    fireEvent.click(remove);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("notes.txt");
    fireEvent.click(screen.getByRole("button", { name: "Keep file" }));
    expect(screen.getByRole("button", { name: "Remove notes.txt" })).toBeTruthy();

    /* confirming removes the chip */
    fireEvent.click(screen.getByRole("button", { name: "Remove notes.txt" }));
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Remove file" }));
    expect(screen.queryByRole("button", { name: "Remove notes.txt" })).toBeNull();
  });
});
