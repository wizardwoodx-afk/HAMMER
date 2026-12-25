import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FadeGlowText } from "./fade-glow-text";

describe("the working word", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("says the word once to a screen reader and hides the loose letters", () => {
    render(<FadeGlowText text="Reading" />);
    expect(screen.getAllByText("Reading")).toHaveLength(1);
    expect(screen.getByRole("status").querySelector("[aria-hidden]")?.children).toHaveLength(7);
  });

  it("lets the old word leave before the new one is set", () => {
    const { rerender } = render(<FadeGlowText text="Reading" />);
    rerender(<FadeGlowText text="Writing" />);
    expect(screen.getByText("Reading").parentElement?.className).toContain("si-word-leaving");
    act(() => void vi.advanceTimersByTime(200));
    expect(screen.getByText("Writing").parentElement?.className).not.toContain("leaving");
  });

  it("stays put when the word flips back before the change lands", () => {
    const { rerender } = render(<FadeGlowText text="Reading" />);
    rerender(<FadeGlowText text="Writing" />);
    rerender(<FadeGlowText text="Reading" />);
    act(() => void vi.advanceTimersByTime(200));
    expect(screen.getByText("Reading").parentElement?.className).not.toContain("leaving");
  });
});
