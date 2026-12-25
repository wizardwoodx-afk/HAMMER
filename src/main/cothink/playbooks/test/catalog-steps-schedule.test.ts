import { describe, expect, it } from "vitest";
import type { Playbook, Routine } from "@co-think/contracts";
import {
  buildStepGraph,
  catalogSummary,
  catalogEntry,
  describeNextRun,
  groupByCategory,
  groupByPlaybook,
  highestRisk,
  nextRoutine,
  riskProfile,
  routineSchedule,
  searchPlaybooks,
  sensitiveTools,
  stepsBetween,
  validateStepGraph,
  writingSteps,
  zeroInputCount
} from "@co-think/playbooks";

const NOW = "2026-11-15T12:00:00.000Z";

function step(id: string, overrides: Partial<Playbook["steps"][number]> = {}): Playbook["steps"][number] {
  return {
    id,
    title: id,
    objective: `do ${id}`,
    allowedTools: ["fs.read"],
    expectedOutputs: [],
    verification: ["output exists"],
    risk: "read",
    optional: false,
    ...overrides
  };
}

function playbook(overrides: Partial<Playbook> = {}): Playbook {
  return {
    id: "pb-1",
    name: "Research brief",
    description: "Search and summarize",
    version: 1,
    category: "research",
    inputs: [],
    steps: [step("search"), step("write", { allowedTools: ["fs.create"], risk: "reversible-write" })],
    completionCriteria: ["brief exists"],
    builtIn: true,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides
  };
}

function routine(overrides: Partial<Routine> = {}): Routine {
  return {
    id: "r-1",
    playbookId: "pb-1",
    name: "Weekday review",
    cron: "0 9 * * *",
    timezone: "UTC",
    enabled: true,
    goalTemplate: "Run it",
    lastRunAt: null,
    nextRunAt: "2026-11-15T13:00:00.000Z",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides
  };
}

describe("playbook catalog", () => {
  it("summarizes counts by category and tool coverage", () => {
    const summary = catalogSummary([
      playbook({ id: "a", category: "research" }),
      playbook({ id: "b", category: "writing", builtIn: false, inputs: [{ key: "topic", label: "Topic" }] }),
      playbook({ id: "c", category: "research" })
    ]);
    expect(summary.total).toBe(3);
    expect(summary.byCategory.research).toBe(2);
    expect(summary.byCategory.writing).toBe(1);
    expect(summary.builtIn).toBe(2);
    expect(summary.custom).toBe(1);
    expect(summary.withInputs).toBe(1);
    expect(summary.tools).toContain("fs.read");
    expect(summary.tools).toContain("fs.create");
  });

  it("finds the highest risk and builds a per-playbook entry", () => {
    const entry = catalogEntry(
      playbook({
        steps: [
          step("a"),
          step("b", { risk: "reversible-write" }),
          step("c", { risk: "destructive", allowedTools: ["fs.move"] })
        ]
      })
    );
    expect(entry.stepCount).toBe(3);
    expect(entry.highestRisk).toBe("destructive");
    expect(entry.tools).toContain("fs.move");
  });

  it("searches over name, category and tools", () => {
    const list = [
      playbook({ id: "a", name: "Research brief", category: "research" }),
      playbook({
        id: "b",
        name: "Week plan",
        category: "personal",
        steps: [step("only", { allowedTools: ["fs.list"] })]
      })
    ];
    expect(searchPlaybooks(list, "research").map((p) => p.id)).toEqual(["a"]);
    expect(searchPlaybooks(list, "fs.create").map((p) => p.id)).toEqual(["a"]);
    expect(searchPlaybooks(list, "fs.list").map((p) => p.id)).toEqual(["b"]);
    expect(searchPlaybooks(list, "   ").length).toBe(2);
  });

  it("groups by category in a fixed order and counts zero-input playbooks", () => {
    const grouped = groupByCategory([playbook({ id: "a" }), playbook({ id: "b", category: "personal" })]);
    expect(grouped.research.map((p) => p.id)).toEqual(["a"]);
    expect(grouped.personal.map((p) => p.id)).toEqual(["b"]);
    expect(grouped.writing).toHaveLength(0);
    expect(zeroInputCount([playbook({ id: "a" }), playbook({ id: "b", inputs: [{ key: "x", label: "X" }] })])).toBe(1);
  });

  it("surfaces sensitive tools from external/destructive steps", () => {
    const tools = sensitiveTools([
      playbook({ steps: [step("a", { risk: "external-write", allowedTools: ["net.fetch"] }), step("b", { risk: "destructive", allowedTools: ["fs.delete"] })] })
    ]);
    expect(tools).toEqual(["fs.delete", "net.fetch"]);
  });
});

describe("playbook step graph", () => {
  it("builds a linear chain with roots and leaves", () => {
    const graph = buildStepGraph(playbook({ steps: [step("a"), step("b"), step("c")] }));
    expect(graph.ids).toEqual(["a", "b", "c"]);
    expect(graph.roots).toEqual(["a"]);
    expect(graph.leaves).toEqual(["c"]);
    expect(graph.depth).toBe(3);
  });

  it("reports structural problems", () => {
    const problems = validateStepGraph(
      playbook({
        steps: [step("Bad Id"), step("no-verify", { verification: [] }), step("no-verify", { verification: [] })]
      })
    );
    const messages = problems.map((p) => p.problem);
    expect(messages).toContain("id must be lowercase kebab-case");
    expect(messages.some((m) => m.includes("duplicate"))).toBe(true);
    expect(messages.some((m) => m.includes("no verification"))).toBe(true);
  });

  it("computes a risk profile and finds writing steps", () => {
    const profile = riskProfile(
      playbook({
        steps: [
          step("a"),
          step("b", { risk: "reversible-write" }),
          step("c", { verification: [], risk: "destructive" })
        ]
      })
    );
    expect(profile.reads).toBe(1);
    expect(profile.writes).toBe(2);
    expect(profile.counts.destructive).toBe(1);
    expect(profile.unverifiable).toEqual(["c"]);
    expect(writingSteps(playbook({ steps: [step("a"), step("b", { risk: "reversible-write" })] })).map((s) => s.id)).toEqual(["b"]);
  });

  it("returns the steps between two ids", () => {
    const between = stepsBetween(playbook({ steps: [step("a"), step("b"), step("c"), step("d")] }), "a", "c");
    expect(between.map((s) => s.id)).toEqual(["b", "c"]);
    expect(stepsBetween(playbook({ steps: [step("a"), step("b")] }), "b", "a")).toHaveLength(0);
  });

  it("highestRisk returns read for an empty or read-only list", () => {
    expect(highestRisk([])).toBe("read");
    expect(highestRisk([step("a")])).toBe("read");
  });
});

describe("routine schedule", () => {
  it("splits due and upcoming and summarizes", () => {
    const schedule = routineSchedule(
      [
        routine({ id: "due", nextRunAt: "2026-11-15T11:00:00.000Z" }),
        routine({ id: "later", nextRunAt: "2026-11-15T18:00:00.000Z" }),
        routine({ id: "paused", enabled: false, nextRunAt: null })
      ],
      NOW
    );
    expect(schedule.total).toBe(3);
    expect(schedule.enabled).toBe(2);
    expect(schedule.disabled).toBe(1);
    expect(schedule.overdueCount).toBe(1);
    expect(schedule.due.map((e) => e.routine.id)).toEqual(["due"]);
    expect(schedule.upcoming.map((e) => e.routine.id)).toEqual(["due", "later"]);
    expect(schedule.summary).toContain("1 due now");
  });

  it("describes the next run in human terms", () => {
    expect(describeNextRun(routine({ nextRunAt: "2026-11-15T12:30:00.000Z" }), NOW)).toContain("30 minutes");
    expect(describeNextRun(routine({ nextRunAt: "2026-11-15T11:00:00.000Z" }), NOW)).toBe("due now");
    expect(describeNextRun(routine({ enabled: false }), NOW)).toBe("paused");
  });

  it("picks the next routine and groups by playbook", () => {
    const next = nextRoutine(
      [routine({ id: "later", nextRunAt: "2026-11-16T09:00:00.000Z" }), routine({ id: "soon", nextRunAt: "2026-11-15T15:00:00.000Z" })],
      NOW
    );
    expect(next?.routine.id).toBe("soon");
    const grouped = groupByPlaybook([routine({ id: "a", playbookId: "pb-1" }), routine({ id: "b", playbookId: "pb-2" })]);
    expect(grouped["pb-1"].map((r) => r.id)).toEqual(["a"]);
    expect(grouped["pb-2"].map((r) => r.id)).toEqual(["b"]);
  });
});