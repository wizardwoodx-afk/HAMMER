import { describe, expect, it } from "vitest";
import {
  ATTENTION_PREFS_KEY,
  buildHistoryItems,
  buildNowItems,
  filterAttentionItems,
  parseAttentionPrefs,
  readAttentionPrefs,
  writeAttentionPrefs,
  type AttentionData,
  type AttentionInsightLike,
} from "./attention";

/* ——— preferences ——— */

describe("attention source preferences", () => {
  it("defaults every source on when nothing is stored", () => {
    expect(parseAttentionPrefs(null)).toEqual({
      tasks: true,
      approvals: true,
      budgets: true,
      handoffs: true,
    });
    expect(parseAttentionPrefs("not json")).toEqual(parseAttentionPrefs(null));
    expect(parseAttentionPrefs("[1,2]")).toEqual(parseAttentionPrefs(null));
  });

  it("honors only an explicit false per source", () => {
    expect(parseAttentionPrefs(JSON.stringify({ budgets: false, tasks: "no" }))).toEqual({
      tasks: true,
      approvals: true,
      budgets: false,
      handoffs: true,
    });
  });

  it("round-trips through storage under the selfimpulse key", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    writeAttentionPrefs(
      { tasks: false, approvals: true, budgets: true, handoffs: false },
      storage,
    );
    expect(store.has(ATTENTION_PREFS_KEY)).toBe(true);
    expect(readAttentionPrefs(storage)).toEqual({
      tasks: false,
      approvals: true,
      budgets: true,
      handoffs: false,
    });
  });
});

/* ——— fixtures ——— */

function insight(patch: Partial<AttentionInsightLike>): AttentionInsightLike {
  return {
    id: "i1",
    title: "Folder drifted",
    description: "Three files changed since the last look.",
    status: "open",
    firstSeenAt: "2026-12-16T09:00:00.000Z",
    lastSeenAt: "2026-12-16T09:00:00.000Z",
    workspaceLabel: "notes",
    ...patch,
  };
}

const systems = {
  pendingApprovals: 2,
  pendingHandoffsToPrimary: 0,
  agentAuthority: { pendingApprovals: 1 },
  budgetIncidents: { open: 1, hardStops: 0 },
  openIncidents: [
    {
      id: "binc1",
      scopeKind: "company",
      scopeId: "acme",
      threshold: "warning",
      observedUsd: 84.5,
      limitUsd: 100,
      pct: 84.5,
      window: "2026-12",
      createdAt: "2026-12-16T08:00:00.000Z",
    },
  ],
  teammates: [
    { id: "tm-aria", name: "Aria" },
    { id: "tm-bo", name: "Bo" },
  ],
};

/* ——— Now ——— */

describe("a finding that repeats", () => {
  it("is one row, naming each chat instead of its id", () => {
    const id = "task_95a0d5bb-36a6-4b4f";
    const items = buildNowItems({
      insights: [insight({ id: "a", workspaceLabel: id }), insight({ id: "b" }), insight({ id: "c", title: "Another" })],
      sessionTitles: new Map([[id, "Pay the bills"]]),
    });
    expect(items).toHaveLength(2);
    expect(items[0]?.places).toEqual([
      { insightId: "a", name: "the chat “Pay the bills”" },
      { insightId: "b", name: "notes" },
    ]);
    expect(items[0]?.detail).not.toContain("task_");
  });
});

describe("buildNowItems", () => {
  it("includes only open watcher findings, newest source first", () => {
    const items = buildNowItems({
      insights: [
        insight({ id: "open1" }),
        insight({ id: "gone1", status: "dismissed", dismissedAt: "2026-12-16T10:00:00.000Z" }),
        insight({ id: "gone2", status: "acted", actedAt: "2026-12-16T11:00:00.000Z" }),
      ],
    });
    expect(items.map((i) => i.id)).toEqual(["insight:open1"]);
    expect(items[0]?.source).toBe("tasks");
    expect(items[0]?.action).toEqual({ kind: "insight-act", insightId: "open1" });
    expect(items[0]?.detail).toContain("notes");
  });

  it("offers the real session when the finding's task is in the workspace", () => {
    const items = buildNowItems({
      insights: [insight({ taskId: "task-9" })],
      sessionIds: ["task-9"],
    });
    expect(items[0]?.actionLabel).toBe("Open task");
    expect(items[0]?.action).toEqual({ kind: "open-session", sessionId: "task-9" });
  });

  it("falls back to Act when the task is not a known session", () => {
    const items = buildNowItems({
      insights: [insight({ taskId: "task-9" })],
      sessionIds: [],
    });
    expect(items[0]?.action).toEqual({ kind: "insight-act", insightId: "i1" });
  });

  it("surfaces both approval counts, with no invented time", () => {
    const items = buildNowItems({ systems });
    const approvals = items.filter((i) => i.source === "approvals");
    expect(approvals.map((i) => i.id)).toEqual(["approvals:teammate", "approvals:agent"]);
    expect(approvals.every((i) => i.at === null)).toBe(true);
    expect(approvals[0]?.detail).toContain("2 routine approvals are");
    expect(approvals[0]?.action).toEqual({ kind: "open-module", moduleId: "enterprise" });
  });

  it("renders one row per open budget incident", () => {
    const items = buildNowItems({ systems });
    const budgets = items.filter((i) => i.source === "budgets");
    expect(budgets).toHaveLength(1);
    expect(budgets[0]?.title).toBe("Budget warning");
    expect(budgets[0]?.detail).toContain("$84.50 of $100.00");
    expect(budgets[0]?.action).toEqual({ kind: "incident-resolve", incidentId: "binc1" });
  });

  it("keeps an honest count row when incidents are open but undetailed", () => {
    const items = buildNowItems({
      systems: { ...systems, openIncidents: [], budgetIncidents: { open: 2, hardStops: 1 } },
    });
    const budgets = items.filter((i) => i.source === "budgets");
    expect(budgets).toHaveLength(1);
    expect(budgets[0]?.id).toBe("incident:summary");
    expect(budgets[0]?.detail).toContain("2 incidents are open");
  });

  it("names pending handoffs from the teammate roster", () => {
    const items = buildNowItems({
      systems,
      handoffs: [
        {
          id: "h1",
          fromTeammateId: "tm-aria",
          toTeammateId: "tm-bo",
          task: "Draft the reply",
          status: "pending",
          createdAt: "2026-12-16T07:30:00.000Z",
        },
        {
          id: "h2",
          fromTeammateId: "tm-bo",
          toTeammateId: "tm-aria",
          task: "Already done",
          status: "completed",
          createdAt: "2026-12-16T07:00:00.000Z",
          resolvedAt: "2026-12-16T07:45:00.000Z",
        },
      ],
    });
    const handoffs = items.filter((i) => i.source === "handoffs");
    expect(handoffs.map((i) => i.id)).toEqual(["handoff:h1"]);
    expect(handoffs[0]?.title).toBe("Handoff from Aria");
    expect(handoffs[0]?.detail).toBe("Draft the reply");
  });

  it("maps computer-takeover states to take/release actions", () => {
    const requested = buildNowItems({
      computer: {
        state: "requested",
        active: { reason: "Sign-in needed", createdAt: "2026-12-16T06:00:00.000Z" },
      },
    });
    expect(requested[0]?.action).toEqual({ kind: "computer-take" });
    expect(requested[0]?.detail).toBe("Sign-in needed");

    const held = buildNowItems({
      computer: {
        state: "taken",
        active: {
          reason: "Manual step",
          createdAt: "2026-12-16T06:00:00.000Z",
          takenAt: "2026-12-16T06:05:00.000Z",
        },
      },
    });
    expect(held[0]?.action).toEqual({ kind: "computer-release" });
    expect(held[0]?.at).toBe("2026-12-16T06:05:00.000Z");

    expect(buildNowItems({ computer: { state: "idle", active: null } })).toEqual([]);
  });

  it("sorts dated items newest first and undated counts last", () => {
    const items = buildNowItems({ systems, insights: [insight({})] });
    expect(items[0]?.id).toBe("insight:i1");
    expect(items[items.length - 1]?.at).toBeNull();
  });
});

/* ——— History ——— */

describe("buildHistoryItems", () => {
  const data: AttentionData = {
    systems,
    sessionIds: ["task-9"],
    insights: [
      insight({
        id: "d1",
        status: "dismissed",
        dismissedAt: "2026-12-16T10:00:00.000Z",
        lastSeenAt: "2026-12-16T09:00:00.000Z",
      }),
      insight({
        id: "a1",
        status: "acted",
        actedAt: "2026-12-16T12:00:00.000Z",
        taskId: "task-9",
      }),
      insight({ id: "o1", status: "open" }),
    ],
    handoffs: [
      {
        id: "h9",
        fromTeammateId: "tm-aria",
        toTeammateId: "tm-bo",
        task: "Ship it",
        status: "completed",
        createdAt: "2026-12-15T07:00:00.000Z",
        resolvedAt: "2026-12-15T08:00:00.000Z",
      },
      {
        id: "hp",
        fromTeammateId: "tm-aria",
        toTeammateId: "tm-bo",
        task: "Still waiting",
        status: "pending",
        createdAt: "2026-12-16T07:00:00.000Z",
      },
    ],
  };

  it("collects only settled records, newest first", () => {
    const items = buildHistoryItems(data);
    expect(items.map((i) => i.id)).toEqual(["insight:a1", "insight:d1", "handoff:h9"]);
    expect(items.map((i) => i.statusLabel)).toEqual(["Work started", "Dismissed", "Completed"]);
  });

  it("offers the started task's session for acted findings only", () => {
    const items = buildHistoryItems(data);
    expect(items[0]?.action).toEqual({ kind: "open-session", sessionId: "task-9" });
    expect(items[1]?.action).toBeNull();
  });
});

/* ——— filtering ——— */

describe("filterAttentionItems", () => {
  it("drops disabled sources from the visible list", () => {
    const items = buildNowItems({ systems, insights: [insight({})] });
    const visible = filterAttentionItems(items, {
      tasks: true,
      approvals: false,
      budgets: false,
      handoffs: true,
    });
    expect(visible.every((i) => i.source === "tasks" || i.source === "handoffs")).toBe(true);
    expect(visible.length).toBe(1);
  });
});
