import { describe, expect, it } from "vitest";
import { sameLiveCounts, sameRecords, type LiveCounts } from "./live-counts";

/* The session view polls live counts every 1.5s. Fresh IPC objects arrive on
   every beat, so equality is structural: identical data must compare equal
   (the poll then keeps the previous state and React skips the repaint). */

function counts(overrides: Partial<LiveCounts> = {}): LiveCounts {
  return {
    subagents: 0,
    shells: 0,
    goal: false,
    runs: [],
    runningSubagents: [],
    runningShells: [],
    ...overrides,
  };
}

function run(status: "running" | "completed"): LiveCounts["runningSubagents"][number] {
  return {
    id: "r1",
    taskId: "t1",
    role: "engineering",
    instruction: "look it up",
    status,
    startedAt: new Date(0).toISOString(),
  };
}

describe("sameRecords", () => {
  it("treats separate copies with the same data as equal", () => {
    expect(sameRecords([{ id: "a", n: 1 }], [{ id: "a", n: 1 }])).toBe(true);
  });

  it("detects a changed field, a changed length and a reorder", () => {
    expect(sameRecords([{ id: "a", n: 1 }], [{ id: "a", n: 2 }])).toBe(false);
    expect(sameRecords([{ id: "a" }], [{ id: "a" }, { id: "b" }])).toBe(false);
    expect(sameRecords([{ id: "a" }, { id: "b" }], [{ id: "b" }, { id: "a" }])).toBe(false);
  });
});

describe("sameLiveCounts", () => {
  it("keeps an idle snapshot equal across polls", () => {
    expect(sameLiveCounts(counts(), counts())).toBe(true);
  });

  it("notices a status flip on one running row", () => {
    const before = counts({
      subagents: 1,
      runningSubagents: [run("running")],
    });
    const after = counts({
      subagents: 1,
      runningSubagents: [run("completed")],
    });
    expect(sameLiveCounts(before, after)).toBe(false);
  });

  it("notices a goal appearing", () => {
    expect(sameLiveCounts(counts(), counts({ goal: true }))).toBe(false);
  });
});
