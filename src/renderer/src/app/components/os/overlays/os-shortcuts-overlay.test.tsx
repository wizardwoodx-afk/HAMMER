import { createElement } from "react";
import type { HTMLAttributes, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useSelfImpulse } from "../../../lib/stores/os-store";
import { OsShortcutsOverlay } from "./os-shortcuts-overlay";

/* Render motion elements as plain DOM: these assertions are about focus
   management, not the spring, and happy-dom's animation stub rejects on
   cancel at unmount. The mock forwards refs because the panel's focus
   entry/trap hangs off its ref. */
vi.mock("framer-motion", async () => {
  const React = await import("react");
  type MotionProps = HTMLAttributes<HTMLDivElement> & {
    initial?: unknown;
    animate?: unknown;
    exit?: unknown;
    transition?: unknown;
  };
  const MotionDiv = React.forwardRef<HTMLDivElement, MotionProps>(
    ({ children, initial, animate, exit, transition, ...rest }, ref) => {
      void initial;
      void animate;
      void exit;
      void transition;
      return React.createElement("div", { ...rest, ref }, children);
    },
  );
  return {
    motion: { div: MotionDiv },
    AnimatePresence: ({ children }: { children?: ReactNode }) => children,
  };
});

/* ============================================================================
   The shortcuts manual is an aria-modal dialog: focus enters the panel on
   open, Tab is trapped inside it, and the opener gets focus back on close.
   ========================================================================= */

let opener: HTMLButtonElement | null = null;

function mountOpener(): HTMLButtonElement {
  opener = document.createElement("button");
  opener.textContent = "Open shortcuts";
  document.body.appendChild(opener);
  opener.focus();
  return opener;
}

beforeEach(() => {
  useSelfImpulse.setState({ shortcutsOpen: true });
});

afterEach(() => {
  cleanup();
  useSelfImpulse.setState({ shortcutsOpen: false });
  opener?.remove();
  opener = null;
});

describe("OsShortcutsOverlay focus", () => {
  it("enters the panel on open and returns to the opener on close", () => {
    const trigger = mountOpener();
    render(createElement(OsShortcutsOverlay));
    const panel = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(document.activeElement).toBe(panel);

    act(() => useSelfImpulse.getState().setShortcutsOpen(false));
    expect(document.activeElement).toBe(trigger);
  });

  it("traps Tab inside the panel", () => {
    mountOpener();
    render(createElement(OsShortcutsOverlay));
    const close = screen.getByRole("button", { name: "Close shortcuts" });
    close.focus();

    /* the close button is both ends of the loop, so both directions wrap
       to it and the browser default is cancelled */
    expect(fireEvent.keyDown(close, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(close);
    expect(fireEvent.keyDown(close, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(close);
  });

  it("pulls focus back in when Tab fires from outside the panel", () => {
    const trigger = mountOpener();
    render(createElement(OsShortcutsOverlay));
    trigger.focus();

    fireEvent.keyDown(trigger, { key: "Tab" });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Close shortcuts" }),
    );
  });

  it("closes on Escape and restores the opener", () => {
    const trigger = mountOpener();
    render(createElement(OsShortcutsOverlay));

    fireEvent.keyDown(window, { key: "Escape" });

    expect(useSelfImpulse.getState().shortcutsOpen).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });
});
