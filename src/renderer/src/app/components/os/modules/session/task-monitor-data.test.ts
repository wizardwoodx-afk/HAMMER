import { describe, expect, it } from "vitest";
import type { Artifact, SubagentRun, Task } from "@shared/types";
import type { LiveToolCall, LiveTurn } from "./use-live-session";
import {
  formatClock,
  latestSummary,
  latestUpdatedAt,
  memoryUpdatesFromTurns,
  mergeArtifacts,
  mergeRuns,
  skillsUsedFromTurns,
  sourcesFromTurns,
} from "./task-monitor-data";

function turn(partial: Partial<LiveTurn> = {}): LiveTurn {
  return {
    id: "t1",
    role: "agent",
    content: "",
    startedAt: "2026-12-18T10:00:00.000Z",
    durationMs: 0,
    ...partial,
  };
}

function call(tool: string, extra: Partial<LiveToolCall> = {}): LiveToolCall {
  return {
    id: `${tool}-1`,
    tool,
    input: "",
    output: "",
    status: "done",
    durationMs: 0,
    ...extra,
  };
}

function run(partial: Partial<SubagentRun> = {}): SubagentRun {
  return {
    id: "run_1",
    taskId: "task_1",
    role: "research",
    instruction: "Read the docs",
    status: "running",
    startedAt: "2026-12-18T10:00:00.000Z",
    ...partial,
  };
}

function task(partial: Partial<Task> = {}): Task {
  return {
    id: "task_1",
    title: "Task",
    objective: "",
    mode: "chat",
    status: "running",
    permissionMode: "manual",
    folders: [],
    messages: [],
    steps: [],
    plan: [],
    artifacts: [],
    createdAt: "2026-12-18T09:00:00.000Z",
    updatedAt: "2026-12-18T09:30:00.000Z",
    ...partial,
  };
}

function artifact(id: string, createdAt: string): Artifact {
  return {
    id,
    name: `${id}.md`,
    relPath: `out/${id}.md`,
    kind: "document",
    size: 10,
    createdAt,
  };
}

describe("task monitor data", () => {
  it("merges registry and live runs, a settled record beating a stale running one", () => {
    const merged = mergeRuns(
      [run({ id: "a", startedAt: "2026-12-18T10:00:00.000Z" })],
      [
        run({ id: "a", status: "completed", startedAt: "2026-12-18T10:00:00.000Z", endedAt: "2026-12-18T10:01:00.000Z" }),
        run({ id: "b", startedAt: "2026-12-18T10:02:00.000Z" }),
      ],
    );
    expect(merged.map((r) => r.id)).toEqual(["b", "a"]);
    expect(merged[1]!.status).toBe("completed");
    /* a live running read never demotes a settled registry record */
    const kept = mergeRuns(
      [run({ id: "a", status: "failed", endedAt: "2026-12-18T10:01:00.000Z" })],
      [run({ id: "a", status: "running" })],
    );
    expect(kept[0]!.status).toBe("failed");
  });

  it("merges artifacts by id, keeps the newer row and sorts newest first", () => {
    const merged = mergeArtifacts(
      [artifact("a", "2026-12-18T10:05:00.000Z")],
      [artifact("a", "2026-12-18T10:00:00.000Z"), artifact("b", "2026-12-18T10:02:00.000Z")],
    );
    expect(merged.map((a) => a.id)).toEqual(["a", "b"]);
    expect(merged[0]!.createdAt).toBe("2026-12-18T10:05:00.000Z");
  });

  it("lists only the skills the run actually loaded, deduped", () => {
    const turns = [
      turn({
        toolCalls: [
          call("read_skill", { input: "a11y" }),
          call("read_skill", { input: "a11y" }),
          call("skill_use", { input: "forms" }),
          call("web_search", { input: "not a skill" }),
        ],
      }),
    ];
    expect(skillsUsedFromTurns(turns)).toEqual(["a11y", "forms"]);
  });

  it("lists real web sources from web and browser calls only", () => {
    const sources = sourcesFromTurns([
      turn({
        toolCalls: [
          call("web_search", { input: "react docs", output: "1. React (react.dev)" }),
          call("web_fetch", { input: "https://example.com/page" }),
          call("browser_open", { input: "https://example.org/x" }),
          call("read_file", { input: "/tmp/notes.md" }),
          call("web_fetch", { input: "https://example.com/page" }),
        ],
      }),
    ]);
    expect(sources.map((s) => [s.kind, s.title])).toEqual([
      ["web", "react docs"],
      ["web", "https://example.com/page"],
      ["browser", "https://example.org/x"],
    ]);
    expect(sources[0]!.detail).toBe("react.dev");
    expect(sources[1]!.url).toBe("https://example.com/page");
    expect(sourcesFromTurns([])).toEqual([]);
  });

  it("counts a memory note only when the remember call really saved it", () => {
    const turns = [
      turn({
        startedAt: "2026-12-18T10:00:00.000Z",
        toolCalls: [
          call("remember", { output: "Saved. Memory now holds 3 notes." }),
          call("remember", { status: "error", output: "This task has no granted folder" }),
          call("remember", { status: "running", output: "" }),
        ],
      }),
      turn({
        startedAt: "2026-12-18T10:05:00.000Z",
        toolCalls: [call("remember", { output: "Saved. Memory now holds 4 notes." })],
      }),
    ];
    expect(memoryUpdatesFromTurns(turns)).toEqual({
      count: 2,
      lastAt: "2026-12-18T10:05:00.000Z",
    });
    expect(memoryUpdatesFromTurns([])).toEqual({ count: 0 });
  });

  it("summarizes the newest running line, never a settled answer", () => {
    const runningStep = task({
      steps: [
        { id: "s1", tool: "read_file", title: "Read the spec", status: "ok", startedAt: "2026-12-18T09:00:00.000Z" },
        { id: "s2", tool: "edit_file", title: "Edit session-view", status: "running", startedAt: "2026-12-18T09:10:00.000Z" },
      ],
    });
    expect(latestSummary(runningStep, [turn({ notes: ["a note"] })])).toBe("Edit session-view");

    const noted = turn({ notes: ["older", "newest note"] });
    expect(latestSummary(task(), [noted])).toBe("newest note");

    const called = turn({ toolCalls: [call("read_file", { title: "Read thread.tsx" })] });
    expect(latestSummary(task(), [called])).toBe("Read thread.tsx");

    expect(latestSummary(task(), [])).toBeUndefined();
  });

  it("dates the read with the newest real timestamp it holds", () => {
    expect(
      latestUpdatedAt(
        task({ updatedAt: "2026-12-18T10:10:00.000Z" }),
        [turn({ startedAt: "2026-12-18T10:05:00.000Z" })],
      ),
    ).toBe("2026-12-18T10:10:00.000Z");
    expect(
      latestUpdatedAt(task({ updatedAt: "2026-12-18T10:00:00.000Z" }), [
        turn({ startedAt: "2026-12-18T10:05:00.000Z" }),
      ]),
    ).toBe("2026-12-18T10:05:00.000Z");
    expect(latestUpdatedAt(task({ updatedAt: "bad" }), [])).toBeUndefined();
  });

  it("formats the elapsed clock as m:ss and h:mm:ss", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(42)).toBe("0:42");
    expect(formatClock(125)).toBe("2:05");
    expect(formatClock(3725)).toBe("1:02:05");
  });
});
