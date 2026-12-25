import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { TEXT_SWAP_MS, TextFadeSwap, textSwapClasses } from "./text-fade-swap";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete document.documentElement.dataset.motionMode;
});

describe("textSwapClasses", () => {
  it("wears nothing while settled", () => {
    expect(textSwapClasses(false, false)).toBe("");
    expect(textSwapClasses(false, true)).toBe("");
  });

  it("travels only when motion is allowed", () => {
    expect(textSwapClasses(true, false)).toContain("translate-y");
    expect(textSwapClasses(true, true)).not.toContain("translate-y");
    expect(textSwapClasses(true, true)).toContain("opacity-0");
  });
});

describe("TextFadeSwap", () => {
  it("keeps the outgoing word until its leave finishes, then shows the next", () => {
    vi.useFakeTimers();
    const { rerender } = render(<TextFadeSwap text="Planning" />);
    rerender(<TextFadeSwap text="Executing" />);
    expect(screen.getByText("Planning")).toBeTruthy();
    expect(screen.queryByText("Executing")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(TEXT_SWAP_MS);
    });
    expect(screen.queryByText("Planning")).toBeNull();
    expect(screen.getByText("Executing")).toBeTruthy();
  });

  it("swaps instantly (no travel) under reduced motion", () => {
    vi.useFakeTimers();
    document.documentElement.dataset.motionMode = "reduced";
    const { rerender } = render(<TextFadeSwap text="Planning" />);
    rerender(<TextFadeSwap text="Executing" />);
    const leaving = screen.getByText("Planning");
    expect(leaving.className).not.toContain("translate-y");
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(screen.getByText("Executing")).toBeTruthy();
  });

  it("announces only when asked", () => {
    const { container, rerender } = render(<TextFadeSwap text="One" />);
    expect(container.querySelector("[aria-live]")).toBeNull();
    rerender(<TextFadeSwap text="Two" announce />);
    expect(container.querySelector("[aria-live='polite']")).toBeTruthy();
  });
});
