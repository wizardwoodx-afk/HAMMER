import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InlineShimmer } from "./inline-shimmer";
import { splitChars } from "./text-shimmer";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete document.documentElement.dataset.motionMode;
});

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

const shimmer = (container: HTMLElement) =>
  container.querySelector("[data-component='inline-shimmer']");

describe("InlineShimmer", () => {
  it("shows nothing for the first 350ms", () => {
    vi.useFakeTimers();
    const { container } = render(<InlineShimmer text="Writing" />);

    expect(shimmer(container)).toBeNull();
    advance(100);
    expect(shimmer(container)).toBeNull();
    advance(250);
    expect(shimmer(container)).toBeTruthy();
  });

  it("never appears when the stream settles before the delay", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<InlineShimmer text="Writing" />);
    advance(100);
    rerender(<InlineShimmer text="Writing" loading={false} />);
    advance(1000);
    expect(shimmer(container)).toBeNull();
  });

  it("is pure decoration by default", () => {
    vi.useFakeTimers();
    const { container } = render(<InlineShimmer text="Writing" />);
    advance(400);

    const root = shimmer(container)!;
    expect(root.getAttribute("aria-hidden")).toBe("true");
    expect(root.getAttribute("role")).toBeNull();
    /* the character cells are hidden too - never read one letter at a time */
    for (const cell of container.querySelectorAll(".ts-char")) {
      expect(cell.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("announces a status name only when labelled", () => {
    vi.useFakeTimers();
    render(<InlineShimmer text="Thinking" label="Thinking" />);
    advance(400);

    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-label")).toBe("Thinking");
    expect(status.getAttribute("aria-hidden")).toBeNull();
    expect(status.querySelector("[aria-hidden='true']")).toBeTruthy();
  });

  it("parks the sweep under reduced motion", () => {
    document.documentElement.dataset.motionMode = "reduced";
    vi.useFakeTimers();
    const { container } = render(<InlineShimmer text="Writing" />);
    advance(400);

    expect(container.querySelectorAll(".ts-shimmer[data-run='true']").length).toBe(0);
    expect(container.textContent).toContain("Writing");
  });

  it("runs the sweep when motion is allowed", () => {
    document.documentElement.dataset.motionMode = "full";
    vi.useFakeTimers();
    const { container } = render(<InlineShimmer text="Writing" />);
    advance(400);

    expect(container.querySelectorAll(".ts-shimmer[data-run='true']").length).toBeGreaterThan(0);
  });

  it("keeps every character cell in both states (no layout shift)", () => {
    vi.useFakeTimers();
    const { container } = render(<InlineShimmer text="Writing" />);
    advance(400);

    const cells = [...container.querySelectorAll(".ts-char")];
    expect(cells.length).toBe(splitChars("Writing").length);
    for (const cell of cells) {
      /* base and shimmer share one grid cell: the box never changes */
      expect(cell.querySelector(".ts-base")).toBeTruthy();
      expect(cell.querySelector(".ts-shimmer")).toBeTruthy();
    }
  });

  it("is deterministic for the same props", () => {
    vi.useFakeTimers();
    const first = render(<InlineShimmer text="Writing" label="Writing" />);
    advance(400);
    const second = render(<InlineShimmer text="Writing" label="Writing" />);
    advance(400);

    expect(second.container.innerHTML).toBe(first.container.innerHTML);
  });
});
