import { describe, expect, it } from "vitest";
import type { HandoffCapsule } from "@co-think/contracts";
import {
  groupBySurface,
  inboxCounts,
  mostUrgent,
  queryInbox
} from "@co-think/selfimpulse";

function capsule(overrides: Partial<HandoffCapsule> = {}): HandoffCapsule {
  return {
    id: "handoff-1",
    createdAt: "2026-11-15T12:00:00.000Z",
    sourceApp: "co-think",
    runId: null,
    title: "Budget review",
    summary: "The budget run produced a verified draft and needs finance sign-off.",
    surface: "conversation",
    selfimpulseMode: "chat",
    positions: [],
    artifactIds: [],
    openQuestions: [],
    goalId: null,
    expiresAt: null,
    ...overrides
  };
}

const FIXTURE: readonly HandoffCapsule[] = [
  capsule({ id: "a", surface: "plan", selfimpulseMode: "cowork", title: "Plan review", summary: "The plan revision needs approval.", createdAt: "2026-11-15T09:00:00.000Z" }),
  capsule({ id: "b", surface: "activity", selfimpulseMode: "cowork", title: "Receipts", summary: "Three artifacts were produced.", createdAt: "2026-11-15T10:00:00.000Z", openQuestions: ["Which entity?"] }),
  capsule({ id: "c", surface: "conversation", selfimpulseMode: "chat", title: "Budget chat", summary: "Discuss the quarterly budget", createdAt: "2026-11-15T11:00:00.000Z" }),
  capsule({ id: "d", surface: "home", selfimpulseMode: "chat", title: "Daily brief", summary: "A clear desk today.", createdAt: "2026-11-15T08:00:00.000Z" })
];

describe("handoff inbox", () => {
  it("counts by surface, mode and open questions", () => {
    const counts = inboxCounts(FIXTURE);
    expect(counts.total).toBe(4);
    expect(counts.bySurface.plan).toBe(1);
    expect(counts.bySurface.activity).toBe(1);
    expect(counts.bySurface.conversation).toBe(1);
    expect(counts.bySurface.home).toBe(1);
    expect(counts.byMode).toEqual({ chat: 2, cowork: 2 });
    expect(counts.withQuestions).toBe(1);
  });

  it("filters by surface and mode", () => {
    const cowork = queryInbox(FIXTURE, { selfimpulseMode: "cowork" });
    expect(cowork.total).toBe(2);
    expect(cowork.entries.every((entry) => entry.selfimpulseMode === "cowork")).toBe(true);
    const plan = queryInbox(FIXTURE, { surface: "plan" });
    expect(plan.entries.map((entry) => entry.id)).toEqual(["a"]);
  });

  it("searches title, summary and open questions", () => {
    const hits = queryInbox(FIXTURE, { search: "budget" });
    expect(hits.total).toBe(1);
    expect(hits.entries.map((entry) => entry.id)).toEqual(["c"]);
    const entity = queryInbox(FIXTURE, { search: "which entity" });
    expect(entity.entries.map((entry) => entry.id)).toEqual(["b"]);
  });

  it("sorts newest first and pages without losing the total", () => {
    const page = queryInbox(FIXTURE, { limit: 2, offset: 1 });
    expect(page.total).toBe(4);
    expect(page.entries.map((entry) => entry.id)).toEqual(["b", "a"]);
  });

  it("groups by surface in a fixed order", () => {
    const groups = groupBySurface(FIXTURE);
    expect(groups.plan.map((entry) => entry.id)).toEqual(["a"]);
    expect(groups.home).toHaveLength(1);
    expect(groups.controls).toHaveLength(0);
  });

  it("picks the most urgent capsule by open questions, then recency", () => {
    const urgent = mostUrgent(FIXTURE);
    expect(urgent?.id).toBe("b");
    const tie = mostUrgent([
      capsule({ id: "x", createdAt: "2026-11-15T09:00:00.000Z" }),
      capsule({ id: "y", createdAt: "2026-11-15T10:00:00.000Z" })
    ]);
    expect(tie?.id).toBe("y");
  });
});