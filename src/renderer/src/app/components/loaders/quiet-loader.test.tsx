import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QuietLoader } from "./os-loader";

/* The calm stage loader: the same wait law as every in-service indicator
   (nothing for 350ms, then a held labelled status), and the mark is static
   under the app's Reduced motion mode - the label carries the information,
   so nothing depends on the sweep. */

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.documentElement.removeAttribute("data-motion-mode");
});

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("QuietLoader", () => {
  it("shows nothing for the first 350ms, then one labelled status", () => {
    vi.useFakeTimers();
    const { container } = render(<QuietLoader label="Loading sessions" />);

    expect(container.querySelector("[role='status']")).toBeNull();
    advance(349);
    expect(container.querySelector("[role='status']")).toBeNull();

    advance(1);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Loading sessions…");
  });

  it("announces the label even when the text is visually hidden", () => {
    vi.useFakeTimers();
    render(<QuietLoader label="Loading sessions" showLabel={false} />);
    advance(350);

    expect(screen.getByRole("status").textContent).toContain("Loading sessions…");
    expect(screen.getByText("Loading sessions…").className).toContain("sr-only");
  });

  it("stands the mark still under reduced motion", () => {
    document.documentElement.setAttribute("data-motion-mode", "reduced");
    vi.useFakeTimers();
    const { container } = render(<QuietLoader label="Loading sessions" />);
    advance(350);

    const mark = container.querySelector("[data-slot='radar-spinner-dots']");
    expect(mark?.getAttribute("data-radar-motion")).toBe("still");
  });

  it("keeps the mark sweeping under full motion", () => {
    vi.useFakeTimers();
    const { container } = render(<QuietLoader label="Loading sessions" />);
    advance(350);

    const mark = container.querySelector("[data-slot='radar-spinner-dots']");
    expect(mark?.getAttribute("data-radar-motion")).toBeNull();
  });

  it("has a stylesheet rule that truly stops the still mark", () => {
    const css = readFileSync(resolve(__dirname, "radar-spinner.css"), "utf8");
    expect(css).toMatch(
      /\[data-slot="radar-spinner-dots"\]\[data-radar-motion="still"\]::before\s*\{[^}]*animation:\s*none/,
    );
  });
});
