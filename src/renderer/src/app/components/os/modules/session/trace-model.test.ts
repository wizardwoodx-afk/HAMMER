import { describe, expect, it } from "vitest";
import type { StepRecord, Task } from "@shared/types";
import type { LiveToolCall, LiveTurn } from "./use-live-session";
import {
  barGeometry,
  buildTrace,
  formatTraceDuration,
  tokenTotals,
  traceStepsFor,
  traceSummaryLine,
} from "./trace-model";

/* ============================================================================
   The trace model is the proof-of-work arithmetic from real records only:
   durations, offsets, the slowest step, token totals, error count and cached
   input when (and only when) a source reports it.
   ========================================================================= */

const T0 = "2026-12-19T10:00:00.000Z";
const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();

function turn(partial: Partial<LiveTurn> = {}): LiveTurn {
  return {
    id: "a1",
    role: "agent",
    content: "",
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

describe("trace model", () => {
  it("reads the turn's real duration and leaves an unreported one null", () => {
    expect(buildTrace(turn({ durationMs: 17_000 })).stats.durationMs).toBe(17_000);
    expect(buildTrace(turn({ durationMs: 0 })).stats.durationMs).toBeNull();
  });

  it("derives per-step offsets from real step stamps against the turn start", () => {
    const model = buildTrace(
      turn({
        durationMs: 20_000,
        toolCalls: [
          call({ id: "t1", durationMs: 3000 }),
          call({ id: "t2", tool: "read_file", durationMs: 4000 }),
        ],
      }),
      {
        task: task({
          steps: [
            step({ id: "s1", callId: "t1", startedAt: at(1000), endedAt: at(4000) }),
            step({ id: "s2", callId: "t2", startedAt: at(5000), endedAt: at(9000) }),
          ],
        }),
      },
    );
    expect(model.steps.map((s) => [s.startOffsetMs, s.endOffsetMs])).toEqual([
      [1000, 4000],
      [5000, 9000],
    ]);
    expect(model.stats.observedMs).toBe(9000);
    /* the scale is the larger of the turn's own duration and the observed span */
    expect(model.scaleMs).toBe(20_000);

    const geo = barGeometry(model.steps[1]!, model.scaleMs);
    expect(geo?.leftPct).toBeCloseTo(25);
    expect(geo?.widthPct).toBeCloseTo(20);
  });

  it("omits offsets when no timestamps exist and ignores skew before the turn", () => {
    const bare = buildTrace(turn({ toolCalls: [call({ durationMs: 2000 })] }));
    expect(bare.steps[0]!.startOffsetMs).toBeNull();
    expect(bare.steps[0]!.endOffsetMs).toBeNull();
    expect(bare.scaleMs).toBeNull();
    expect(barGeometry(bare.steps[0]!, bare.scaleMs)).toBeNull();

    const skewed = buildTrace(turn({ toolCalls: [call({ id: "t1" })] }), {
      task: task({
        steps: [step({ callId: "t1", startedAt: at(-5000), endedAt: at(2000) })],
      }),
    });
    expect(skewed.steps[0]!.startOffsetMs).toBeNull();
  });

  it("badges only a unique slowest step", () => {
    const unique = buildTrace(
      turn({
        toolCalls: [
          call({ id: "t1", durationMs: 1200 }),
          call({ id: "t2", durationMs: 9000 }),
          call({ id: "t3", durationMs: 500 }),
        ],
      }),
    );
    expect(unique.slowestStepId).toBe("tool-t2");

    const tied = buildTrace(
      turn({
        toolCalls: [
          call({ id: "t1", durationMs: 5000 }),
          call({ id: "t2", durationMs: 5000 }),
        ],
      }),
    );
    expect(tied.slowestStepId).toBeNull();
    expect(buildTrace(turn()).slowestStepId).toBeNull();
  });

  it("totals only the token sides the turn really reported", () => {
    expect(tokenTotals({ input: 1200, output: 300 })).toEqual({
      input: 1200,
      output: 300,
      total: 1500,
    });
    /* the live stream 0-fills the input side: it must read as absent */
    expect(tokenTotals({ input: 0, output: 512 })).toEqual({
      input: null,
      output: 512,
      total: 512,
    });
    expect(tokenTotals({ input: 0, output: 0 })).toBeNull();
    expect(tokenTotals(undefined)).toBeNull();
    expect(buildTrace(turn({ tokens: { input: 10, output: 5 } })).stats.tokens?.total).toBe(15);
  });

  it("keeps task usage separate from the turn's own numbers", () => {
    const usage = { input: 9000, output: 2000, total: 11_000 };
    const model = buildTrace(turn({ tokens: { input: 10, output: 5 } }), {
      task: task({ usage }),
    });
    expect(model.runUsage).toEqual(usage);
    expect(model.stats.tokens?.total).toBe(15);

    expect(
      buildTrace(turn(), { task: task({ usage: { input: 0, output: 0, total: 0 } }) })
        .runUsage,
    ).toBeNull();
    expect(buildTrace(turn()).runUsage).toBeNull();
  });

  it("reports cached input and LLM calls only from an explicit source", () => {
    const bare = buildTrace(turn());
    expect(bare.stats.cachedInputTokens).toBeNull();
    expect(bare.stats.llmCalls).toBeNull();

    const reported = buildTrace(turn(), { cachedInputTokens: 2048, llmCalls: 4 });
    expect(reported.stats.cachedInputTokens).toBe(2048);
    expect(reported.stats.llmCalls).toBe(4);
  });

  it("counts real tool calls and errors from the record", () => {
    const model = buildTrace(
      turn({
        error: "provider overloaded",
        toolCalls: [
          call({ id: "t1", durationMs: 10 }),
          call({ id: "t2", status: "error" }),
          /* the composed plan card is not a tool execution */
          call({ id: "plan:task_1", tool: "todo.write" }),
        ],
      }),
    );
    expect(model.stats.toolCalls).toBe(2);
    expect(model.stats.errors).toBe(2); // the failed call + the failed turn
    expect(model.steps.filter((s) => s.kind === "failed")).toHaveLength(2);
  });

  it("keeps every step label real: notes verbatim, tools by registry phase", () => {
    const steps = traceStepsFor(
      turn({
        notes: ["Opening example.com in your browser.", "   "],
        thinking: "hmm",
        thinkingMs: 4200,
        toolCalls: [
          call({ id: "t1", tool: "run_command" }),
          call({ id: "t2", tool: "ask_user" }),
          call({ id: "t3", tool: "subagents.dispatch" }),
        ],
      }),
    );
    expect(steps.map((s) => s.label)).toEqual([
      "Opening example.com in your browser.",
      "Thought",
      "Ran command",
      "Asked you",
      "Dispatched sub-agents",
    ]);
    expect(steps.map((s) => s.kind)).toEqual([
      "model",
      "model",
      "tool",
      "waiting",
      "handoff",
    ]);
    expect(steps[1]!.durationMs).toBe(4200);
    expect(steps[3]!.durationMs).toBeNull();
  });

  it("speaks live phase words for a call still running", () => {
    const steps = traceStepsFor(
      turn({ toolCalls: [call({ tool: "run_command", status: "running" })] }),
    );
    expect(steps[0]!.label).toBe("Running command…");
  });

  it("formats durations compactly and summarizes the collapsed line", () => {
    expect(formatTraceDuration(400)).toBe("400ms");
    expect(formatTraceDuration(1234)).toBe("1.2s");
    expect(formatTraceDuration(17_000)).toBe("17s");
    expect(formatTraceDuration(65_000)).toBe("1m 05s");
    expect(
      traceSummaryLine(buildTrace(turn({ durationMs: 17_000, notes: ["a", "b", "c"] }))),
    ).toBe("3 steps · 17s");
    expect(traceSummaryLine(buildTrace(turn({ notes: ["one"] })))).toBe("1 step");
  });
});
