import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModulePageSkeleton } from "./ModulePageSkeleton";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete document.documentElement.dataset.motionMode;
});

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

const page = (container: HTMLElement) =>
  container.querySelector("[data-component='module-page-skeleton']");

const bones = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-component='shimmer-bone']")];

/* a box is reserved when the element declares both axes (size-* covers both,
   explicit width and height utilities, aspect ratios, or flex-1 for the
   cross axis) */
const RESERVES_HEIGHT = /(?:^|\s)(?:size-|h-|min-h-|aspect-)/;
const RESERVES_WIDTH = /(?:^|\s)(?:size-|w-|min-w-|flex-1|inset-0)/;

describe("ModulePageSkeleton", () => {
  it("holds the page back until the delay passes", () => {
    vi.useFakeTimers();
    const { container } = render(<ModulePageSkeleton />);

    expect(page(container)).toBeNull();
    advance(349);
    expect(page(container)).toBeNull();
    advance(1);
    expect(page(container)).toBeTruthy();
  });

  it("renders nothing once the load has settled", () => {
    vi.useFakeTimers();
    const { container } = render(<ModulePageSkeleton loading={false} />);
    advance(1000);
    expect(page(container)).toBeNull();
  });

  it("announces the page once and hides every bone", () => {
    vi.useFakeTimers();
    const { container } = render(<ModulePageSkeleton label="Loading Sessions" />);
    advance(400);

    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-label")).toBe("Loading Sessions");
    for (const bone of bones(container)) {
      expect(bone.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("reserves both axes for every bone (no layout shift)", () => {
    vi.useFakeTimers();
    const { container } = render(<ModulePageSkeleton />);
    advance(400);

    const all = bones(container);
    expect(all.length).toBeGreaterThan(10);
    for (const bone of all) {
      expect(bone.className).toMatch(RESERVES_HEIGHT);
      expect(bone.className).toMatch(RESERVES_WIDTH);
    }

    /* the frame and every row keep a fixed height */
    const root = page(container)!;
    expect(root.className).toContain("h-full");
    for (const row of container.querySelectorAll("[data-slot='module-page-row']")) {
      expect(row.className).toContain("h-14");
    }
  });

  it("clamps the row count to a small deterministic range", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<ModulePageSkeleton rows={99} />);
    advance(400);
    expect(container.querySelectorAll("[data-slot='module-page-row']").length).toBe(12);

    rerender(<ModulePageSkeleton rows={0} />);
    expect(container.querySelectorAll("[data-slot='module-page-row']").length).toBe(1);

    rerender(<ModulePageSkeleton rows={Number.NaN} />);
    expect(container.querySelectorAll("[data-slot='module-page-row']").length).toBe(1);

    rerender(<ModulePageSkeleton rows={4} />);
    expect(container.querySelectorAll("[data-slot='module-page-row']").length).toBe(4);
  });

  it("reserves the side panel only when asked, and only on wide viewports", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<ModulePageSkeleton />);
    advance(400);

    const aside = container.querySelector("aside")!;
    expect(aside.className).toContain("hidden");
    expect(aside.className).toContain("lg:block");
    expect(aside.className).toContain("w-64");

    rerender(<ModulePageSkeleton aside={false} />);
    expect(container.querySelector("aside")).toBeNull();
  });

  it("holds a static fill under reduced motion", () => {
    document.documentElement.dataset.motionMode = "reduced";
    vi.useFakeTimers();
    const { container } = render(<ModulePageSkeleton />);
    advance(400);

    for (const bone of bones(container)) {
      expect(bone.className).not.toContain("bone-calm");
      expect(bone.className).toContain("bg-[var(--skeleton-base)]");
    }
    /* static never means collapsed: the frame is still fully reserved */
    expect(container.querySelectorAll("[data-slot='module-page-row']").length).toBe(6);
  });

  it("is deterministic for the same props", () => {
    vi.useFakeTimers();
    const first = render(<ModulePageSkeleton rows={3} label="Loading Drive" />);
    advance(400);
    const second = render(<ModulePageSkeleton rows={3} label="Loading Drive" />);
    advance(400);

    expect(second.container.innerHTML).toBe(first.container.innerHTML);
  });
});
