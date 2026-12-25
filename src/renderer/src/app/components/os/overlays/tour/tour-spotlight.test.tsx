import { createElement } from "react";
import type { HTMLAttributes, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Tour } from "./tour-types";
import { TourSpotlight } from "./tour-spotlight";

/* Render motion elements as plain DOM: the assertions are about focus
   management, and happy-dom's animation stub rejects on cancel at unmount. */
vi.mock("framer-motion", async () => {
  const React = await import("react");
  type MotionProps = HTMLAttributes<HTMLDivElement> & {
    initial?: unknown;
    animate?: unknown;
    exit?: unknown;
    transition?: unknown;
    layout?: unknown;
  };
  const MotionDiv = React.forwardRef<HTMLDivElement, MotionProps>(
    ({ children, initial, animate, exit, transition, layout, ...rest }, ref) => {
      void initial;
      void animate;
      void exit;
      void transition;
      void layout;
      return React.createElement("div", { ...rest, ref }, children);
    },
  );
  return {
    motion: { div: MotionDiv },
    AnimatePresence: ({ children }: { children?: ReactNode }) => children,
  };
});

/* ============================================================================
   The spotlight card is aria-modal: focus enters it, Tab stays inside it,
   and finish / skip hand focus back to whatever opened the walk.
   ========================================================================= */

const TOUR: Tour = {
  id: "test-tour",
  name: "Test walk",
  steps: [
    { id: "step-1", title: "First look", body: "The first thing." },
    { id: "step-2", title: "Second look", body: "The second thing." },
  ],
};

let opener: HTMLButtonElement | null = null;

function mountOpener(): HTMLButtonElement {
  opener = document.createElement("button");
  opener.textContent = "Start the walk";
  document.body.appendChild(opener);
  opener.focus();
  return opener;
}

function renderSpotlight(index = 0) {
  const props = {
    tour: TOUR,
    index,
    onBack: vi.fn(),
    onNext: vi.fn(),
    onFinish: vi.fn(),
    onSkip: vi.fn(),
  };
  const view = render(createElement(TourSpotlight, props));
  return { props, view };
}

afterEach(() => {
  cleanup();
  opener?.remove();
  opener = null;
});

describe("TourSpotlight focus", () => {
  it("takes focus into the card when the walk opens", () => {
    mountOpener();
    renderSpotlight();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Next" }));
  });

  it("traps Tab inside the card", () => {
    mountOpener();
    renderSpotlight();
    const skip = screen.getByRole("button", { name: "Skip the tour" });
    const next = screen.getByRole("button", { name: "Next" });

    next.focus();
    expect(fireEvent.keyDown(next, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(skip);

    expect(fireEvent.keyDown(skip, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(next);
  });

  it("pulls Tab back in when focus is outside the card", () => {
    const trigger = mountOpener();
    renderSpotlight();
    trigger.focus();

    fireEvent.keyDown(trigger, { key: "Tab" });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Skip the tour" }),
    );
  });

  it("returns focus to the opener on skip", () => {
    const trigger = mountOpener();
    const { props } = renderSpotlight();

    fireEvent.click(screen.getByRole("button", { name: "Skip the tour" }));

    expect(props.onSkip).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trigger);
  });

  it("returns focus to the opener on finish", () => {
    const trigger = mountOpener();
    const { props } = renderSpotlight(1);

    fireEvent.click(screen.getByRole("button", { name: "Finish" }));

    expect(props.onFinish).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trigger);
  });

  it("returns focus to the opener when the walk unmounts", () => {
    const trigger = mountOpener();
    const { view } = renderSpotlight();

    view.unmount();

    expect(document.activeElement).toBe(trigger);
  });
});
