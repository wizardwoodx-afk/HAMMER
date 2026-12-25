import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ContextBreakdownView } from "@shared/types";
import { ContextPane, formatPercent, formatTokens } from "./context-pane";

/* the config runs without test globals, so Testing Library cannot register
   its own auto-cleanup: each test unmounts what it rendered */
afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

function fixture(over: Partial<ContextBreakdownView> = {}): ContextBreakdownView {
  return {
    taskId: "task_1",
    total: 12_480,
    budget: 48_000,
    percent: 26,
    cacheHitPercent: 61.5,
    categories: [
      { id: "messages", label: "Messages", tokens: 6_000, percent: 48.1, meta: "12 messages", tone: "chart-1" },
      { id: "toolResults", label: "Shell & tool results", tokens: 4_000, percent: 32.1, meta: "8 results", tone: "chart-2" },
      { id: "checkpoint", label: "Checkpoint", tokens: 0, percent: 0, tone: "chart-4" },
      { id: "system", label: "System prompt", tokens: 2_000, percent: 16, tone: "chart-1" },
      { id: "skills", label: "Skills", tokens: 480, percent: 3.8, tone: "chart-5" },
    ],
    series: [
      { index: 1, tokens: 3_000, peak: false },
      { index: 2, tokens: 6_000, peak: false },
      { index: 3, tokens: 12_480, peak: true },
    ],
    ...over,
  };
}

function install(view: ContextBreakdownView | null): ReturnType<typeof vi.fn> {
  const contextBreakdown = vi.fn(async () => view);
  (window as unknown as { selfimpulse: unknown }).selfimpulse = { contextBreakdown };
  return contextBreakdown;
}

describe("context pane", () => {
  it("renders the header meter, the cache hit and the biggest tiles", async () => {
    const read = install(fixture());
    render(<ContextPane taskId="task_1" refreshMs={0} />);

    expect(await screen.findByText("12.5k / 48k tokens")).toBeTruthy();
    expect(screen.getByText("26%")).toBeTruthy();
    expect(screen.getByText("Cache hit 61.5%")).toBeTruthy();
    expect(screen.getByRole("img", { name: /26 percent of the context budget used/ })).toBeTruthy();
    expect(read).toHaveBeenCalledWith("task_1");
    // messages 6k is the biggest, so it is a tile AND a row
    expect(screen.getAllByText("Messages").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("12 messages").length).toBeGreaterThanOrEqual(1);
  });

  it("shows no cache line when no real cache figure exists", async () => {
    install(fixture({ cacheHitPercent: null }));
    render(<ContextPane taskId="task_1" refreshMs={0} />);
    await screen.findByText("12.5k / 48k tokens");
    expect(screen.queryByText(/Cache hit/)).toBeNull();
  });

  it("swaps compact counts for exact ones with the Raw toggle", async () => {
    install(fixture());
    render(<ContextPane taskId="task_1" refreshMs={0} />);
    await screen.findByText("12.5k / 48k tokens");

    const raw = screen.getByRole("button", { name: "Raw" });
    expect(raw.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(raw);
    expect(raw.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("12,480 / 48,000 tokens")).toBeTruthy();
  });

  it("lists Session and Setup & rules rows and omits empty categories", async () => {
    install(fixture());
    render(<ContextPane taskId="task_1" refreshMs={0} />);
    await screen.findByText("Session");
    expect(screen.getByText("Setup & rules")).toBeTruthy();
    expect(screen.getAllByText("Shell & tool results").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("System prompt").length).toBeGreaterThanOrEqual(1);
    // checkpoint has zero tokens: no row, no tile
    expect(screen.queryByText("Checkpoint")).toBeNull();
  });

  it("renders Added over time from a real series and omits it when empty", async () => {
    install(fixture());
    const { unmount } = render(<ContextPane taskId="task_1" refreshMs={0} />);
    await screen.findByText("Added over time");
    expect(screen.getByText(/peak \+/)).toBeTruthy();
    unmount();

    install(fixture({ series: [] }));
    render(<ContextPane taskId="task_1" refreshMs={0} />);
    await screen.findByText("12.5k / 48k tokens");
    expect(screen.queryByText("Added over time")).toBeNull();
  });

  it("keeps honest empties: no task and an empty context", async () => {
    const { unmount } = render(<ContextPane taskId={null} refreshMs={0} />);
    expect(screen.getByText("Context is measured once this session has a task.")).toBeTruthy();
    unmount();

    install(fixture({ total: 0, percent: 0, categories: [], series: [] }));
    render(<ContextPane taskId="task_1" refreshMs={0} />);
    expect(await screen.findByText("Nothing is in context yet.")).toBeTruthy();
  });

  it("formats tokens and percents honestly", () => {
    expect(formatTokens(999, false)).toBe("999");
    expect(formatTokens(12_480, false)).toBe("12.5k");
    expect(formatTokens(48_000, false)).toBe("48k");
    expect(formatTokens(1_200_000, false)).toBe("1.2m");
    expect(formatTokens(12_480, true)).toBe("12,480");
    expect(formatPercent(0.4)).toBe("<1%");
    expect(formatPercent(48.1)).toBe("48.1%");
    expect(formatPercent(16)).toBe("16%");
  });
});
