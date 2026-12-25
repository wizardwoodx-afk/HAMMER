import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { TEXT_SHIMMER_SWAP_MS } from "./text-shimmer-machine";
import { splitChars, TextShimmer } from "./text-shimmer";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete document.documentElement.dataset.motionMode;
});

describe("splitChars", () => {
  it("yields one cell per visible unit", () => {
    expect(splitChars("abc")).toEqual(["a", "b", "c"]);
    expect(splitChars("")).toEqual([]);
    expect(splitChars("😀")).toEqual(["😀"]);
  });

  it("keeps a joined emoji together when the runtime can segment graphemes", () => {
    const canSegment = typeof Intl !== "undefined" && "Segmenter" in Intl;
    expect(splitChars("👩‍👩‍👧")).toHaveLength(canSegment ? 1 : 5);
  });
});

describe("TextShimmer", () => {
  it("gives assistive tech the whole word once and hides the visual cells", () => {
    const { container } = render(<TextShimmer text="Loading models" />);
    expect(screen.getByText("Loading models")).toBeTruthy();
    const cells = container.querySelectorAll(".ts-char");
    expect(cells.length).toBe(splitChars("Loading models").length);
    for (const cell of cells) expect(cell.getAttribute("aria-hidden")).toBe("true");
  });

  it("runs the sweep when active, keeps it through the crossfade, then parks", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<TextShimmer text="ab" />);
    expect(container.querySelector(".text-shimmer")?.getAttribute("data-active")).toBe("true");
    expect(container.querySelectorAll(".ts-shimmer[data-run='true']").length).toBe(2);

    rerender(<TextShimmer text="ab" active={false} />);
    expect(container.querySelector(".text-shimmer")?.getAttribute("data-active")).toBeNull();
    /* the sweep outlives `active` by the 220 ms crossfade so it never freezes mid-fade */
    expect(container.querySelectorAll(".ts-shimmer[data-run='true']").length).toBe(2);

    act(() => vi.advanceTimersByTime(TEXT_SHIMMER_SWAP_MS));
    expect(container.querySelectorAll(".ts-shimmer[data-run='true']").length).toBe(0);
  });

  it("parks the sweep at once under reduced motion", () => {
    document.documentElement.dataset.motionMode = "reduced";
    const { container, rerender } = render(<TextShimmer text="ab" active={false} />);
    expect(container.querySelectorAll(".ts-shimmer[data-run='true']").length).toBe(0);
    rerender(<TextShimmer text="ab" />);
    expect(container.querySelectorAll(".ts-shimmer[data-run='true']").length).toBe(2);
  });

  it("gives every cell its sweep index", () => {
    const { container } = render(<TextShimmer text="abc" />);
    const cells = [...container.querySelectorAll<HTMLElement>(".ts-char")];
    expect(cells.map((cell) => cell.style.getPropertyValue("--ts-index"))).toEqual(["0", "1", "2"]);
  });
});
