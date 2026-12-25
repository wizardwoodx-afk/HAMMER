import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { StepRecord, Task } from "@shared/types";
import type { LiveToolCall, LiveTurn } from "./use-live-session";
import { TracePanel } from "./trace-panel";

/* ============================================================================
   The trace under a finished turn: collapsed by default, expanding into our
   own inline panel (never a modal), every stat from real data only.
   ========================================================================= */

const T0 = "2026-12-19T10:00:00.000Z";
const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();

function turn(partial: Partial<LiveTurn> = {}): LiveTurn {
  return {
    id: "a1",
    role: "agent",
    content: "the answer",
    startedAt: T0,
    durationMs: 0,
    ...partial,
  };
}

function call(partial: Partial<LiveToolCall> = {}): LiveToolCall {
  return {
    id: "t1",
    tool: "run_command",
    input: "npm test",
    output: "",
    status: "done",
    durationMs: 0,
    ...partial,
  };
}

function step(partial: Partial<StepRecord> = {}): StepRecord {
  return {
    id: "s1",
    tool: "run_command",
    title: "Run command",
    status: "ok",
    startedAt: at(1000),
    endedAt: at(4000),
    ...partial,
  };
}

function task(partial: Partial<Task> = {}): Task {
  return {
    id: "task_1",
    title: "Trace task",
    objective: "",
    mode: "chat",
    status: "done",
    permissionMode: "manual",
    folders: [],
    messages: [],
    steps: [],
    plan: [],
    artifacts: [],
    createdAt: T0,
    updatedAt: T0,
    ...partial,
  };
}

function openTrace(): HTMLButtonElement {
  const trigger = screen.getByRole("button", { name: /trace/i });
  fireEvent.click(trigger);
  return trigger as HTMLButtonElement;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("trace panel", () => {
  it("stays collapsed by default and expands to the real step list", () => {
    render(
      <TracePanel
        turn={turn({
          durationMs: 17_000,
          notes: ["Opening glm.ai in your browser."],
          toolCalls: [call({ id: "t1", durationMs: 1200 })],
        })}
      />,
    );
    const trigger = screen.getByRole("button", { name: /2 steps · 17s trace/i });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-controls")).toBeNull();
    expect(screen.queryByText("Opening glm.ai in your browser.")).toBeNull();

    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const panelId = trigger.getAttribute("aria-controls");
    expect(panelId).toBeTruthy();
    expect(document.getElementById(panelId as string)).toBeTruthy();
    expect(screen.getByRole("region", { name: /turn trace/i })).toBeTruthy();
    expect(screen.getByText("Opening glm.ai in your browser.")).toBeTruthy();
    expect(screen.getByText("Ran command")).toBeTruthy();
  });

  it("renders nothing for a turn without steps", () => {
    const { container } = render(<TracePanel turn={turn()} />);
    expect(container.innerHTML).toBe("");
  });

  it("says not reported instead of 0-filling, and omits cached input", () => {
    render(<TracePanel turn={turn({ toolCalls: [call()] })} />);
    openTrace();

    const duration = screen.getByText("Duration").parentElement!;
    expect(within(duration).getByText("not reported")).toBeTruthy();
    const tokens = screen.getByText("Tokens").parentElement!;
    expect(within(tokens).getByText("not reported")).toBeTruthy();
    const llm = screen.getByText("LLM calls").parentElement!;
    expect(within(llm).getByText("not reported")).toBeTruthy();
    expect(screen.queryByText("Cached input")).toBeNull();

    const tools = screen.getByText("Tool calls").parentElement!;
    expect(within(tools).getByText("1")).toBeTruthy();
    const errors = screen.getByText("Errors").parentElement!;
    expect(within(errors).getByText("0")).toBeTruthy();
  });

  it("shows cached input and LLM calls when a backend surface reports them", () => {
    render(
      <TracePanel turn={turn({ notes: ["one"] })} cachedInputTokens={2048} llmCalls={4} />,
    );
    openTrace();
    expect(screen.getByText("Cached input")).toBeTruthy();
    expect(screen.getByText("2K tok")).toBeTruthy();
    const llm = screen.getByText("LLM calls").parentElement!;
    expect(within(llm).getByText("4")).toBeTruthy();
  });

  it("badges the unique slowest step and no other", () => {
    render(
      <TracePanel
        turn={turn({
          toolCalls: [
            call({ id: "t1", tool: "run_command", durationMs: 1000 }),
            call({ id: "t2", tool: "web_search", durationMs: 5000 }),
          ],
        })}
      />,
    );
    openTrace();
    const slow = screen.getByText("Searched the web").closest("li")!;
    expect(within(slow).getByText("Slowest")).toBeTruthy();
    const fast = screen.getByText("Ran command").closest("li")!;
    expect(within(fast).queryByText("Slowest")).toBeNull();
  });

  it("positions a bar only from real step offsets, and shows the task total apart", () => {
    render(
      <TracePanel
        turn={turn({ durationMs: 20_000, toolCalls: [call({ id: "t1", durationMs: 3000 })] })}
        task={task({
          usage: { input: 9000, output: 2000, total: 11_000 },
          steps: [step({ callId: "t1", startedAt: at(1000), endedAt: at(4000) })],
        })}
      />,
    );
    openTrace();
    const row = screen.getByText("Ran command").closest("li")!;
    const track = row.querySelector("[data-trace-bar]")!;
    expect(track.childElementCount).toBe(1);
    const fill = track.firstElementChild as HTMLElement;
    expect(fill.style.left).toBe("5%");
    expect(fill.style.width).toBe("15%");
    expect(screen.getByText("Task total · 9K in / 2K out")).toBeTruthy();
  });

  it("leaves the bar empty when no timestamps exist", () => {
    render(<TracePanel turn={turn({ toolCalls: [call()] })} />);
    openTrace();
    const row = screen.getByText("Ran command").closest("li")!;
    expect(row.querySelector("[data-trace-bar]")!.childElementCount).toBe(0);
  });

  it("plays, pauses and speeds through the steps with keyboard-safe controls", () => {
    vi.useFakeTimers();
    render(<TracePanel turn={turn({ notes: ["first", "second", "third"] })} />);
    openTrace();
    const rows = () => screen.getAllByRole("listitem");

    fireEvent.click(screen.getByRole("button", { name: "Play step playback" }));
    expect(rows()[0]!.getAttribute("aria-current")).toBe("step");

    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(rows()[0]!.getAttribute("aria-current")).toBeNull();
    expect(rows()[1]!.getAttribute("aria-current")).toBe("step");

    fireEvent.click(screen.getByRole("button", { name: "Pause step playback" }));
    act(() => {
      vi.advanceTimersByTime(1800);
    });
    expect(rows()[1]!.getAttribute("aria-current")).toBe("step");

    fireEvent.click(screen.getByRole("button", { name: "Playback speed 1x" }));
    fireEvent.click(screen.getByRole("button", { name: "Play step playback" }));
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(rows()[2]!.getAttribute("aria-current")).toBe("step");
    /* the last step ends the playback */
    expect(screen.getByRole("button", { name: "Play step playback" })).toBeTruthy();
  });

  it("stops playback when the trace folds", () => {
    vi.useFakeTimers();
    render(<TracePanel turn={turn({ notes: ["first", "second", "third"] })} />);
    const trigger = openTrace();
    fireEvent.click(screen.getByRole("button", { name: "Play step playback" }));
    expect(screen.getAllByRole("listitem")[0]!.getAttribute("aria-current")).toBe("step");

    fireEvent.click(trigger); // collapse mid-playback
    act(() => {
      vi.advanceTimersByTime(1800);
    });
    fireEvent.click(trigger); // reopen
    const rows = screen.getAllByRole("listitem");
    expect(rows[0]!.getAttribute("aria-current")).toBe("step");
    expect(rows[1]!.getAttribute("aria-current")).toBeNull();
  });

  it("reads the backend task on open, never before", async () => {
    const getTask = vi.fn(async () => task({ usage: { input: 100, output: 50, total: 150 } }));
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = { getTask };

    render(<TracePanel turn={turn({ notes: ["one"] })} taskId="task_1" />);
    expect(getTask).not.toHaveBeenCalled();

    openTrace();
    await waitFor(() => expect(getTask).toHaveBeenCalledWith("task_1"));
    await waitFor(() =>
      expect(screen.getByText("Task total · 100 in / 50 out")).toBeTruthy(),
    );
  });
});
