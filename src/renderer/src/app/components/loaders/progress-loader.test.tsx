import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeProgress, ProgressLoader } from "./progress-loader";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("normalizeProgress", () => {
  it("clamps a real reading to the track", () => {
    expect(normalizeProgress(-20)).toBe(0);
    expect(normalizeProgress(0)).toBe(0);
    expect(normalizeProgress(42.5)).toBe(42.5);
    expect(normalizeProgress(100)).toBe(100);
    expect(normalizeProgress(140)).toBe(100);
  });

  it("answers null when no honest value is known", () => {
    expect(normalizeProgress(undefined)).toBeNull();
    expect(normalizeProgress(null)).toBeNull();
    expect(normalizeProgress(Number.NaN)).toBeNull();
    expect(normalizeProgress(Number.POSITIVE_INFINITY)).toBeNull();
    expect(normalizeProgress(Number.NEGATIVE_INFINITY)).toBeNull();
  });
});

describe("ProgressLoader", () => {
  it("renders a real value at once with its exact ARIA reading", () => {
    const { container } = render(<ProgressLoader value={42.6} label="Uploading assets" />);
    const bar = screen.getByRole("progressbar");

    expect(bar.getAttribute("aria-label")).toBe("Uploading assets");
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe("100");
    expect(bar.getAttribute("aria-valuenow")).toBe("43");

    const fill = container.querySelector<HTMLElement>(".progress-loader__fill")!;
    expect(fill.getAttribute("data-indeterminate")).toBe("false");
    expect(fill.style.transform).toBe("scaleX(0.426)");
    /* the fill moves by transform only - never a layout width */
    expect(fill.style.width).toBe("");
  });

  it("clamps out-of-range readings instead of lying past the track", () => {
    render(<ProgressLoader value={140} />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
    cleanup();

    render(<ProgressLoader value={-20} />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("0");
  });

  it("waits 350ms before the indeterminate segment, then holds it", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<ProgressLoader label="Preparing" />);

    expect(container.querySelector("[role='progressbar']")).toBeNull();
    advance(100);
    expect(container.querySelector("[role='progressbar']")).toBeNull();
    advance(250);
    expect(container.querySelector("[role='progressbar']")).toBeTruthy();

    rerender(<ProgressLoader label="Preparing" loading={false} />);
    advance(200);
    expect(container.querySelector("[role='progressbar']")).toBeTruthy();
    advance(300);
    expect(container.querySelector("[role='progressbar']")).toBeNull();
  });

  it("never claims a value it does not have", () => {
    vi.useFakeTimers();
    const { container } = render(<ProgressLoader showValue />);
    advance(400);

    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    expect(bar.getAttribute("data-state")).toBe("indeterminate");
    expect(container.textContent).not.toMatch(/\d+%/);
  });

  it("paints the percent readout only for a real value", () => {
    render(<ProgressLoader value={64} showValue />);
    const readout = screen.getByText("64%");
    expect(readout.getAttribute("aria-hidden")).toBe("true");
    /* the slot is styled by its own class (tabular-nums lives in the CSS so
       the digits never tick the width) */
    expect(readout.className).toContain("progress-loader__value");
    const css = readFileSync(resolve(__dirname, "progress-loader.css"), "utf8");
    expect(css).toMatch(/\.progress-loader__value\s*\{[^}]*font-variant-numeric:\s*tabular-nums/);
  });

  it("marks a finished bar complete instead of still loading", () => {
    render(<ProgressLoader value={100} label="Uploading assets" />);
    const bar = screen.getByRole("progressbar");

    expect(bar.getAttribute("data-state")).toBe("complete");
    expect(bar.getAttribute("aria-valuenow")).toBe("100");
  });

  it("falls back to the honest segment when the value disappears", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<ProgressLoader value={40} />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("40");

    rerender(<ProgressLoader value={null} />);
    advance(400);
    const bar = container.querySelector("[role='progressbar']")!;
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    expect(bar.getAttribute("data-state")).toBe("indeterminate");
  });

  it("is static under reduced motion (CSS contract)", () => {
    const css = readFileSync(resolve(__dirname, "progress-loader.css"), "utf8");

    /* the only animation is gated on the app's motion mode… */
    expect(css).toMatch(
      /html:not\(\[data-motion-mode='reduced'\]\)[^{]*\{[^}]*animation:\s*progress-loader-slide/,
    );
    /* …and the reduced tier parks the segment and drops the transition */
    expect(css).toMatch(
      /html\[data-motion-mode='reduced'\][^{]*\{[^}]*animation:\s*none/,
    );
    expect(css).toMatch(
      /html\[data-motion-mode='reduced'\][^{]*\{[^}]*transition:\s*none/,
    );
  });

  it("is deterministic for the same props", () => {
    const first = render(<ProgressLoader value={37} label="Indexing" showValue />);
    const second = render(<ProgressLoader value={37} label="Indexing" showValue />);

    expect(second.container.innerHTML).toBe(first.container.innerHTML);
  });
});
