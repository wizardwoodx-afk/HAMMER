import { describe, expect, it } from "vitest";
import type { WorkRun } from "@/lib/work-record";
import {
  deriveLiveAvatar,
  expressionForWorkRun,
  signalOfRun,
  type AgentRunSignal,
  type LiveDeriveInput,
} from "./live-presence";

/* The honesty law, as executable cases: every face traces to a record.
   Busy signals (open asks, live runs) outrank rest; rest never pretends
   to be work; sleep needs genuine quiet on BOTH clocks (your messages
   and your hands), and any fresh interaction wakes the face at once. */

const NOW = 10_000_000;
const MIN = 60_000;

function input(over: Partial<LiveDeriveInput> = {}): LiveDeriveInput {
  return {
    now: NOW,
    waiting: false,
    lastUserAt: NOW - 1000,
    lastInteractionAt: NOW - 1000,
    bootedAt: NOW - 1000,
    sleepAfterMs: 5 * MIN,
    ...over,
  };
}

function run(over: Partial<AgentRunSignal> = {}): AgentRunSignal {
  return {
    status: "running",
    at: NOW - MIN,
    updated: NOW - 1000,
    openStepKind: null,
    openTool: null,
    ...over,
  };
}

describe("deriveLiveAvatar — busy signals outrank everything", () => {
  it("an open ask means waiting, even mid-run", () => {
    const r = deriveLiveAvatar(input({ waiting: true, run: run({ openStepKind: "read" }) }));
    expect(r).toMatchObject({ expression: "waiting", phase: "waiting", busy: true });
  });

  it("a waiting run means waiting", () => {
    const r = deriveLiveAvatar(input({ run: run({ status: "waiting" }) }));
    expect(r.expression).toBe("waiting");
    expect(r.busy).toBe(true);
  });

  it("a running run with no tool step open is thinking — the model is generating", () => {
    const r = deriveLiveAvatar(input({ run: run() }));
    expect(r).toMatchObject({ expression: "thinking", phase: "thinking", busy: true });
  });

  it("a plan/think step open is still thinking", () => {
    expect(deriveLiveAvatar(input({ run: run({ openStepKind: "plan" }) })).expression).toBe("thinking");
    expect(
      deriveLiveAvatar(input({ run: run({ openStepKind: "other", openTool: "think_deeply" }) })).expression,
    ).toBe("thinking");
  });

  it("a real tool step open is working", () => {
    const r = deriveLiveAvatar(input({ run: run({ openStepKind: "read", openTool: "read_file" }) }));
    expect(r).toMatchObject({ expression: "working", phase: "working", busy: true });
    expect(deriveLiveAvatar(input({ run: run({ openStepKind: "run", openTool: "run_tests" }) })).expression).toBe("working");
  });

  it("a fresh finish flashes happy, then settles", () => {
    expect(deriveLiveAvatar(input({ run: run({ status: "done", updated: NOW - 1000 }) }))).toMatchObject({
      expression: "happy",
      phase: "done",
    });
    const stale = deriveLiveAvatar(
      input({ run: run({ status: "done", updated: NOW - 60_000 }), lastInteractionAt: NOW - 40_000 }),
    );
    expect(stale.expression).not.toBe("happy");
  });

  it("a fresh failure stays legible as concerned, then rests", () => {
    expect(deriveLiveAvatar(input({ run: run({ status: "error", updated: NOW - 5000 }) }))).toMatchObject({
      expression: "concerned",
      phase: "concerned",
    });
    const stale = deriveLiveAvatar(input({ run: run({ status: "error", updated: NOW - 200_000 }) }));
    expect(stale.expression).not.toBe("concerned");
  });
});

describe("deriveLiveAvatar — the quiet clocks", () => {
  it("fresh hands mean listening, never sleep", () => {
    const r = deriveLiveAvatar(
      input({ lastUserAt: NOW - 30 * MIN, lastInteractionAt: NOW - 1000, bootedAt: NOW - 30 * MIN }),
    );
    expect(r).toMatchObject({ expression: "listening", phase: "listening", depth: "awake" });
  });

  it("message-quiet past the setting with hands recently still = drowsy, lids heavy", () => {
    const r = deriveLiveAvatar(
      input({ lastUserAt: NOW - 6 * MIN, lastInteractionAt: NOW - 50_000, bootedAt: NOW - 6 * MIN }),
    );
    expect(r).toMatchObject({ expression: "sleeping", phase: "drowsy", depth: "drowsy", busy: false });
  });

  it("long quiet on both clocks = light sleep", () => {
    const r = deriveLiveAvatar(
      input({ lastUserAt: NOW - 6 * MIN, lastInteractionAt: NOW - 3 * MIN, bootedAt: NOW - 6 * MIN }),
    );
    expect(r).toMatchObject({ expression: "sleeping", phase: "sleeping", depth: "light" });
  });

  it("much longer quiet = deep sleep", () => {
    const r = deriveLiveAvatar(
      input({ lastUserAt: NOW - 15 * MIN, lastInteractionAt: NOW - 10 * MIN, bootedAt: NOW - 15 * MIN }),
    );
    expect(r).toMatchObject({ expression: "sleeping", phase: "sleeping", depth: "deep" });
  });

  it("sleep disabled (Infinity) never sleeps, however quiet", () => {
    const r = deriveLiveAvatar(
      input({ sleepAfterMs: Infinity, lastUserAt: NOW - 120 * MIN, lastInteractionAt: NOW - 120 * MIN }),
    );
    expect(r.phase).toBe("idle");
  });

  it("before the sleep setting elapses, quiet is just idle awake", () => {
    const r = deriveLiveAvatar(
      input({ lastUserAt: NOW - 2 * MIN, lastInteractionAt: NOW - 2 * MIN, bootedAt: NOW - 2 * MIN }),
    );
    expect(r).toMatchObject({ expression: "idle", depth: "awake" });
  });

  it("with no message ever recorded, the boot clock starts the quiet", () => {
    const r = deriveLiveAvatar(
      input({ lastUserAt: 0, lastInteractionAt: NOW - 3 * MIN, bootedAt: NOW - 8 * MIN }),
    );
    expect(r.phase).toBe("sleeping");
  });

  it("a paused run says nothing busy — rest rules apply", () => {
    const r = deriveLiveAvatar(input({ run: run({ status: "paused" as AgentRunSignal["status"] }) }));
    expect(r.busy).toBe(false);
    expect(r.expression).toBe("listening"); // fresh interaction still shows
  });
});

describe("signalOfRun + expressionForWorkRun", () => {
  const step = (over: Partial<WorkRun["steps"][number]> = {}) => ({
    id: "s1",
    tool: "read_file",
    title: "Read a file",
    kind: "read" as const,
    state: "running" as const,
    at: NOW - 5000,
    end: null,
    ...over,
  });

  it("finds the newest open step and ignores closed ones", () => {
    const signal = signalOfRun({
      steps: [step({ id: "old", end: NOW - 1000, state: "done" }), step({ id: "open", tool: "run_tests", kind: "run" })],
    } as WorkRun);
    expect(signal.openStepKind).toBe("run");
    expect(signal.openTool).toBe("run_tests");
  });

  it("no open step reads as thinking while running", () => {
    expect(expressionForWorkRun({ status: "running", steps: [step({ end: NOW, state: "done" })] })).toBe("thinking");
  });

  it("status words map honestly", () => {
    expect(expressionForWorkRun({ status: "waiting", steps: [] })).toBe("waiting");
    expect(expressionForWorkRun({ status: "done", steps: [] })).toBe("happy");
    expect(expressionForWorkRun({ status: "error", steps: [] })).toBe("concerned");
    expect(expressionForWorkRun({ status: "running", steps: [step()] })).toBe("working");
  });
});
