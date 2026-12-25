import { describe, expect, it } from "vitest";
import {
  goalExists,
  sessionStatusFromActivity,
  settledPillWord,
  streamingPillWord,
} from "./status-pill";

/* The pill above the composer may say "Following goal" / "Goal reached" only
   when REAL goal state exists: a goal id on the session, or a hands-off record
   on it. The task objective is not a goal signal (every task has one), and a
   zero-turn session is idle no matter what its task record says. */

const HANDS_OFF = {
  goal: {
    objective: "Ship the release",
    criteria: ["tests pass"],
    startedAt: "2026-12-18T10:00:00.000Z",
    met: [],
  },
  budget: { maxTurns: 60, maxSeconds: 1800, maxStalls: 3 },
  turns: 3,
  stalls: 0,
  denials: [],
  outcome: {
    stop: "complete",
    reason: "all checkpoints closed",
    at: "2026-12-18T10:40:00.000Z",
    turns: 3,
    criteriaMet: 1,
    criteriaTotal: 1,
  },
};

describe("goalExists", () => {
  it("is false with no goal state at all", () => {
    expect(goalExists(undefined)).toBe(false);
    expect(goalExists(null)).toBe(false);
    expect(goalExists({})).toBe(false);
    expect(goalExists({ id: "   ", handsOff: null })).toBe(false);
  });

  it("is true when the session carries a goal id", () => {
    expect(goalExists({ id: "goal-7" })).toBe(true);
  });

  it("is true when a hands-off record exists, even a settled one", () => {
    expect(goalExists({ handsOff: HANDS_OFF })).toBe(true);
    expect(goalExists({ handsOff: { ...HANDS_OFF, outcome: undefined } })).toBe(true);
  });

  it("does not trust a malformed hands-off read across the bridge", () => {
    expect(goalExists({ handsOff: { goal: { objective: "x" } } })).toBe(false);
    expect(goalExists({ handsOff: "not a ledger" })).toBe(false);
  });
});

describe("streamingPillWord", () => {
  it("speaks the goal only when one exists", () => {
    expect(streamingPillWord(true)).toBe("Following goal");
    expect(streamingPillWord(false)).toBe("Working");
  });
});

describe("settledPillWord", () => {
  it("never claims a goal was reached without one", () => {
    expect(settledPillWord({ goal: false })).toBe("Done");
    expect(settledPillWord({ goal: true })).toBe("Goal reached ✓");
  });

  it("keeps the error and stop branches ahead of the goal word", () => {
    expect(settledPillWord({ goal: true, error: "provider failed" })).toBe(
      "Stopped with an error",
    );
    expect(settledPillWord({ goal: false, stopKind: "wire" })).toBe(
      "Stopped with an error",
    );
    expect(settledPillWord({ goal: true, stopKind: "user" })).toBe("Stopped");
  });
});

describe("sessionStatusFromActivity", () => {
  const base = {
    isStreaming: false,
    hasLiveActivity: false,
    turnCount: 0,
    taskStatus: "running",
  };

  it("is idle for a zero-turn session even when the task record says running", () => {
    expect(sessionStatusFromActivity(base)).toBe("idle");
  });

  it("is running while a stream is in flight", () => {
    expect(sessionStatusFromActivity({ ...base, isStreaming: true })).toBe("running");
  });

  it("is done once a live turn settles and nothing asks for a person", () => {
    expect(
      sessionStatusFromActivity({
        ...base,
        hasLiveActivity: true,
        turnCount: 2,
      }),
    ).toBe("done");
    /* a faulted settle says so instead of claiming Done */
    expect(
      sessionStatusFromActivity({
        ...base,
        hasLiveActivity: true,
        turnCount: 2,
        settledStatus: "error",
      }),
    ).toBe("error");
  });

  it("waits only while a person's answer is genuinely pending", () => {
    expect(
      sessionStatusFromActivity({
        ...base,
        hasLiveActivity: true,
        turnCount: 2,
        needsPerson: true,
      }),
    ).toBe("waiting");
    /* a parked seeded run with no live turn still waits */
    expect(
      sessionStatusFromActivity({
        ...base,
        turnCount: 3,
        taskStatus: "waiting",
      }),
    ).toBe("waiting");
    /* a stream in flight is running even with an approval open */
    expect(
      sessionStatusFromActivity({
        ...base,
        isStreaming: true,
        needsPerson: true,
      }),
    ).toBe("running");
  });

  it("keeps the task record's status for a seeded session with turns", () => {
    expect(
      sessionStatusFromActivity({
        ...base,
        turnCount: 3,
        taskStatus: "done",
      }),
    ).toBe("done");
    expect(
      sessionStatusFromActivity({
        ...base,
        turnCount: 3,
        taskStatus: "error",
      }),
    ).toBe("error");
  });
});
