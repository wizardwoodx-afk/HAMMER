import { describe, expect, it } from "vitest";
import type {
  Commitment,
  CommitmentEvidence,
  CommitmentRevision,
  DriftSignal
} from "@co-think/contracts";
import {
  actionable,
  commitmentOverview,
  commitmentTimeline,
  daysOverdue,
  hasOverdue,
  mostUrgentCommitment,
  needsConfirmation,
  nextActionFor,
  rankNextActions,
  timelineCounts,
  timelineSignals
} from "@co-think/commitments";

const NOW = "2026-11-15T12:00:00.000Z";

function commitment(overrides: Partial<Commitment> = {}): Commitment {
  return {
    id: "com-1",
    title: "Send the budget",
    detail: "",
    status: "open",
    statement: "Send the budget by Friday",
    confirmed: true,
    revision: 1,
    dueAt: "2026-11-20T12:00:00.000Z",
    remindAt: null,
    source: "user",
    goalId: null,
    runId: null,
    createdAt: "2026-11-15T08:00:00.000Z",
    updatedAt: "2026-11-15T08:00:00.000Z",
    completedAt: null,
    outcomeNote: null,
    ...overrides
  };
}

function signal(overrides: Partial<DriftSignal> = {}): DriftSignal {
  return {
    id: "drift-1",
    commitmentId: "com-1",
    kind: "overdue",
    severity: "warn",
    detail: "Past due",
    suggestedNextStep: "Complete it",
    evidenceRefs: [],
    detectedAt: "2026-11-15T10:00:00.000Z",
    acknowledgedAt: null,
    ...overrides
  };
}

describe("commitment overview", () => {
  it("buckets open commitments by urgency", () => {
    const overview = commitmentOverview(
      [
        commitment({ id: "over", dueAt: "2026-11-10T12:00:00.000Z" }),
        commitment({ id: "soon", dueAt: "2026-11-16T06:00:00.000Z" }),
        commitment({ id: "later", dueAt: "2026-12-01T12:00:00.000Z" }),
        commitment({ id: "weird", dueAt: "not-a-date" })
      ],
      NOW
    );
    expect(overview.overdue.map((entry) => entry.id)).toEqual(["over"]);
    expect(overview.dueSoon.map((entry) => entry.id)).toEqual(["soon"]);
    expect(overview.upcoming.map((entry) => entry.id)).toEqual(["later"]);
    expect(overview.someday.map((entry) => entry.id)).toEqual(["weird"]);
    expect(overview.buckets).toHaveLength(4);
  });

  it("counts by status and never buckets resolved commitments", () => {
    const overview = commitmentOverview(
      [
        commitment({ id: "a", status: "open" }),
        commitment({ id: "b", status: "done", completedAt: NOW }),
        commitment({ id: "c", status: "cancelled" }),
        commitment({ id: "d", status: "missed", dueAt: "2026-11-10T12:00:00.000Z" })
      ],
      NOW
    );
    expect(overview.total).toBe(4);
    expect(overview.done).toBe(1);
    expect(overview.cancelled).toBe(1);
    expect(overview.missed).toBe(1);
    // Only the missed one is open/actionable and overdue; done + cancelled are not bucketed.
    expect(overview.overdue.map((entry) => entry.id)).toEqual(["d"]);
  });

  it("writes a headline that reflects what needs attention", () => {
    const clear = commitmentOverview([commitment({ dueAt: "2026-12-01T12:00:00.000Z" })], NOW);
    expect(clear.headline).toContain("No commitment needs attention");

    const busy = commitmentOverview(
      [
        commitment({ id: "over", dueAt: "2026-11-10T12:00:00.000Z" }),
        commitment({ id: "vague", confirmed: false })
      ],
      NOW
    );
    expect(busy.headline).toContain("1 overdue");
    expect(busy.headline).toContain("1 awaiting confirmation");
  });

  it("picks the most urgent commitment (overdue first)", () => {
    const urgent = mostUrgentCommitment(
      [
        commitment({ id: "later", dueAt: "2026-12-01T12:00:00.000Z" }),
        commitment({ id: "over", dueAt: "2026-11-10T12:00:00.000Z" })
      ],
      NOW
    );
    expect(urgent?.id).toBe("over");
  });

  it("reports confirmation needs, overdue presence and days past due", () => {
    expect(needsConfirmation([commitment({ confirmed: false }), commitment({ confirmed: true })])).toBe(1);
    expect(hasOverdue([commitment({ dueAt: "2026-11-10T12:00:00.000Z" })], NOW)).toBe(true);
    expect(hasOverdue([commitment({ dueAt: "2026-12-01T12:00:00.000Z" })], NOW)).toBe(false);
    expect(daysOverdue(commitment({ dueAt: "2026-11-10T12:00:00.000Z" }), NOW)).toBe(5);
    expect(daysOverdue(commitment({ dueAt: "2026-12-01T12:00:00.000Z" }), NOW)).toBe(0);
  });
});

describe("commitment timeline", () => {
  const revision: CommitmentRevision = {
    id: "rev-1",
    commitmentId: "com-1",
    field: "dueAt",
    from: "2026-11-18T12:00:00.000Z",
    to: "2026-11-20T12:00:00.000Z",
    reason: "Finance needs another day",
    by: "user",
    at: "2026-11-11T09:00:00.000Z"
  };
  const evidence: CommitmentEvidence = {
    id: "ev-1",
    commitmentId: "com-1",
    kind: "user-statement",
    ref: "com-1",
    label: "You said: send the budget by Friday",
    scope: null,
    observedAt: "2026-11-12T09:30:00.000Z"
  };
  const signals: readonly DriftSignal[] = [
    signal({ id: "drift-open", detectedAt: "2026-11-13T10:00:00.000Z", acknowledgedAt: null }),
    signal({
      id: "drift-ack",
      kind: "artifact-missing",
      detectedAt: "2026-11-13T11:00:00.000Z",
      acknowledgedAt: "2026-11-13T12:00:00.000Z"
    })
  ];

  it("merges revisions, evidence and signals in chronological order", () => {
    const events = commitmentTimeline({
      commitment: commitment({
        createdAt: "2026-11-10T08:00:00.000Z",
        status: "done",
        completedAt: "2026-11-14T16:00:00.000Z",
        outcomeNote: "Delivered."
      }),
      revisions: [revision],
      evidence: [evidence],
      signals
    });
    expect(events.map((event) => event.kind)).toEqual([
      "created",
      "revised",
      "evidence",
      "signal",
      "signal",
      "completed"
    ]);
    expect(events[0]!.at).toBe("2026-11-10T08:00:00.000Z");
    expect(events[events.length - 1]!.at).toBe("2026-11-14T16:00:00.000Z");
  });

  it("counts events by kind and surfaces only unacknowledged signals", () => {
    const events = commitmentTimeline({
      commitment: commitment({ status: "done", completedAt: NOW }),
      revisions: [revision],
      evidence: [evidence],
      signals
    });
    const counts = timelineCounts(events);
    expect(counts.created).toBe(1);
    expect(counts.revised).toBe(1);
    expect(counts.evidence).toBe(1);
    expect(counts.signal).toBe(2);
    expect(counts.completed).toBe(1);
    expect(timelineSignals(events).map((event) => event.id)).toEqual(["drift-open"]);
  });

  it("anchors a cancelled commitment at its update time", () => {
    const events = commitmentTimeline({
      commitment: commitment({ status: "cancelled", updatedAt: "2026-11-15T09:00:00.000Z" })
    });
    expect(events[events.length - 1]!.kind).toBe("cancelled");
  });
});

describe("commitment next actions", () => {
  it("puts confirmation first for a vague commitment", () => {
    const action = nextActionFor(commitment({ confirmed: false }), [], NOW);
    expect(action.action).toBe("Confirm the wording");
    expect(action.priority).toBe(95);
  });

  it("escalates an overdue commitment above everything else", () => {
    const action = nextActionFor(commitment({ dueAt: "2026-11-10T12:00:00.000Z" }), [], NOW);
    expect(action.action).toBe("Complete, reschedule, or withdraw");
    expect(action.priority).toBeGreaterThanOrEqual(90);
  });

  it("reads the drift signals to pick a specific next step", () => {
    const moved = nextActionFor(
      commitment({ dueAt: "2026-12-01T12:00:00.000Z" }),
      [signal({ kind: "deadline-moved" })],
      NOW
    );
    expect(moved.action).toBe("Re-check the real deadline");

    const prereq = nextActionFor(
      commitment({ dueAt: "2026-12-01T12:00:00.000Z" }),
      [signal({ kind: "prerequisite-open" })],
      NOW
    );
    expect(prereq.action).toBe("Resolve the prerequisites");
  });

  it("treats resolved commitments as nothing-to-do at priority 0", () => {
    expect(nextActionFor(commitment({ status: "done" })).priority).toBe(0);
    expect(nextActionFor(commitment({ status: "cancelled" })).priority).toBe(0);
  });

  it("ranks a list most-urgent first with a stable tie-break", () => {
    const ranked = rankNextActions(
      [
        commitment({ id: "b", dueAt: "2026-12-01T12:00:00.000Z" }),
        commitment({ id: "a", dueAt: "2026-11-14T12:00:00.000Z" }),
        commitment({ id: "c", confirmed: false })
      ],
      [],
      NOW
    );
    // confirmation (95) outranks a 1-day overdue (91), which outranks a future one (10)
    expect(ranked.top?.commitmentId).toBe("c");
    expect(ranked.actions.map((action) => action.commitmentId)).toEqual(["c", "a", "b"]);
  });

  it("breaks priority ties by commitment id for a stable order", () => {
    const ranked = rankNextActions(
      [
        commitment({ id: "z", dueAt: "2026-12-10T12:00:00.000Z" }),
        commitment({ id: "a", dueAt: "2026-12-09T12:00:00.000Z" })
      ],
      [],
      NOW
    );
    // Both are future (priority 10); the tie breaks alphabetically.
    expect(ranked.actions.map((action) => action.commitmentId)).toEqual(["a", "z"]);
  });

  it("filters to only the commitments that still need a human action", () => {
    const list = actionable(
      [
        commitment({ id: "done", status: "done" }),
        commitment({ id: "open", dueAt: "2026-12-01T12:00:00.000Z" })
      ],
      [],
      NOW
    );
    expect(list.map((action) => action.commitmentId)).toEqual(["open"]);
  });
});