import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCAL_AGENT } from "./local-agent";
import type { LiveTurn } from "./use-live-session";

/* The live line is the turn's "what's happening now": a named -ing step while
   a tool works, quiet text + dots while it thinks, an elapsed clock after 3s,
   one polite announcement, and a watchdog that resolves a silent turn to an
   error with retry instead of spinning forever. The markdown pipeline is
   mocked: this suite is about the status area, not the renderer. */

vi.mock("@/components/markdown", async () => {
  const { createElement } = await import("react");
  return {
    MarkdownRenderer: ({ content }: { content: string }) =>
      createElement("div", { "data-testid": "markdown" }, content),
  };
});

vi.mock("@/components/markdown/markdown-renderer", async () => {
  const { createElement } = await import("react");
  return {
    IncrementalMarkdown: ({ content }: { content: string }) =>
      createElement("div", { "data-testid": "streaming-markdown" }, content),
  };
});

import { AgentTurnRow, TURN_STALL_MS } from "./turn-rows";
import { TooltipProvider } from "@/components/ui/tooltip";

function streamingTurn(patch: Partial<LiveTurn> = {}): LiveTurn {
  return {
    id: "a1",
    role: "agent",
    agentId: LOCAL_AGENT.id,
    content: "",
    startedAt: new Date().toISOString(),
    durationMs: 0,
    streaming: true,
    notes: [],
    toolCalls: [],
    ...patch,
  };
}

const RUNNING_READ = {
  id: "t1",
  tool: "read_file",
  input: "src/app.ts",
  output: "",
  status: "running" as const,
};

const wrap = (ui: React.ReactNode) => <TooltipProvider>{ui}</TooltipProvider>;

function renderRow(turn: LiveTurn, onRetry = () => undefined) {
  return render(wrap(<AgentTurnRow turn={turn} agent={LOCAL_AGENT} onRetry={onRetry} />));
}

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-motion-mode");
  vi.useRealTimers();
});

describe("AgentTurnRow live status", () => {
  it("leaves the running tool step to its card and still announces it politely", () => {
    renderRow(streamingTurn({ toolCalls: [RUNNING_READ] }));
    /* the tool card is the step's one status: the live line does not repeat it */
    expect(document.querySelector("[data-live-step]")).toBeNull();
    expect(screen.getAllByText("Reading files…")).toHaveLength(1);
    expect(document.querySelector("[data-turn-announcement]")!.textContent).toBe("Reading files");
  });

  it("speaks thinking as quiet text, not a named tool step", () => {
    renderRow(streamingTurn({ notes: ["Planning the approach"] }));
    const row = document.querySelector("[data-live-mode]")!;
    expect(row.getAttribute("data-live-mode")).toBe("thinking");
    expect(document.querySelector("[data-live-dots]")).toBeTruthy();
    expect(document.querySelector("[data-turn-announcement]")!.textContent).toBe("Thinking");
  });

  it("starts with Connecting the moment a turn opens with nothing arrived", () => {
    renderRow(streamingTurn());
    expect(document.querySelector("[data-live-step]")?.textContent).toBe("Connecting…");
    expect(document.querySelector("[data-turn-announcement]")!.textContent).toBe("Connecting");
  });

  it("adds the live row's elapsed clock only after three seconds", () => {
    vi.useFakeTimers();
    renderRow(streamingTurn({ notes: ["Planning the approach"] }));
    expect(screen.queryByText(/^\d+s$/)).toBeNull();
    act(() => vi.advanceTimersByTime(4000));
    expect(screen.getByText("4s")).toBeTruthy();
  });

  it("keeps the live step words under reduced motion", () => {
    document.documentElement.setAttribute("data-motion-mode", "reduced");
    renderRow(streamingTurn({ notes: ["Planning the approach"] }));
    const step = document.querySelector("[data-live-step]")!;
    expect(step.textContent).toBe("Thinking…");
  });

  it("shimmers the running step's word on its tool card in full motion", () => {
    document.documentElement.setAttribute("data-motion-mode", "full");
    renderRow(streamingTurn({ toolCalls: [RUNNING_READ] }));
    expect(screen.getByText("Reading files…").className).toContain("shine-text");
  });
});

describe("AgentTurnRow one status, one timer", () => {
  it("yields its live line to the running tool card instead of repeating the step", () => {
    renderRow(streamingTurn({ toolCalls: [RUNNING_READ] }));
    /* the tool card is the step's one status: no second live line */
    expect(document.querySelector("[data-live-step]")).toBeNull();
    expect(screen.getAllByText("Reading files…")).toHaveLength(1);
  });

  it("never shows two live timers in one turn", () => {
    vi.useFakeTimers();
    renderRow(
      streamingTurn({
        toolCalls: [{ ...RUNNING_READ, startedAtMs: Date.now() - 12_000 }],
      }),
    );
    act(() => vi.advanceTimersByTime(4000));
    const timers = [...document.querySelectorAll("span")].filter((el) =>
      /^\d+(\.\d+)?s$/.test(el.textContent ?? ""),
    );
    expect(timers).toHaveLength(1);
  });

  it("yields the thinking word to the reasoning block", () => {
    renderRow(streamingTurn({ thinking: "weighing options", thinkingMs: 2500 }));
    expect(document.querySelector("[data-live-step]")).toBeNull();
    expect(screen.queryByText("Thinking…")).toBeNull();
    expect(screen.getByRole("button", { name: "Collapse reasoning" })).toBeTruthy();
  });
});

describe("AgentTurnRow streaming caret", () => {
  it("carries the caret while text streams and retires it once settled", () => {
    const streaming = streamingTurn({ content: "half an answer" });
    const { rerender } = renderRow(streaming);
    expect(document.querySelector("[data-streaming-caret]")).toBeTruthy();

    rerender(
      wrap(
        <AgentTurnRow
          turn={{ ...streaming, streaming: false }}
          agent={LOCAL_AGENT}
          onRetry={() => undefined}
        />,
      ),
    );
    expect(document.querySelector("[data-streaming-caret]")).toBeNull();
    expect(screen.getByTestId("markdown").textContent).toBe("half an answer");
  });
});

describe("AgentTurnRow stall watchdog", () => {
  it("resolves a silent turn to an error with retry instead of spinning", () => {
    vi.useFakeTimers();
    const onRetry = vi.fn();
    renderRow(streamingTurn(), onRetry);

    expect(document.querySelector("[data-live-step]")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();

    act(() => vi.advanceTimersByTime(TURN_STALL_MS));

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("stopped reporting progress");
    expect(document.querySelector("[data-live-step]")).toBeNull();
    expect(document.querySelector("[data-turn-announcement]")!.textContent).toBe(
      "The agent stopped reporting progress",
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("re-arms on progress: a note before the limit keeps the turn live", () => {
    vi.useFakeTimers();
    const { rerender } = renderRow(streamingTurn());

    act(() => vi.advanceTimersByTime(TURN_STALL_MS - 1000));
    rerender(
      wrap(
        <AgentTurnRow
          turn={streamingTurn({ notes: ["Searching your docs"] })}
          agent={LOCAL_AGENT}
          onRetry={() => undefined}
        />,
      ),
    );
    act(() => vi.advanceTimersByTime(TURN_STALL_MS - 1000));

    expect(screen.queryByRole("alert")).toBeNull();
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("clears when the turn settles", () => {
    vi.useFakeTimers();
    const { rerender } = renderRow(streamingTurn());
    act(() => vi.advanceTimersByTime(TURN_STALL_MS - 1000));
    rerender(
      wrap(
        <AgentTurnRow
          turn={streamingTurn({ streaming: false })}
          agent={LOCAL_AGENT}
          onRetry={() => undefined}
        />,
      ),
    );
    act(() => vi.advanceTimersByTime(TURN_STALL_MS));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Keep waiting re-arms one more window instead of giving up", () => {
    vi.useFakeTimers();
    renderRow(streamingTurn());
    act(() => vi.advanceTimersByTime(TURN_STALL_MS));
    expect(screen.getByRole("alert")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Keep waiting" }));
    expect(screen.queryByRole("alert")).toBeNull();

    act(() => vi.advanceTimersByTime(TURN_STALL_MS));
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});
