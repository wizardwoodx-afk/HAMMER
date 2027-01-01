import { describe, expect, it } from "vitest";
import { openAndMigrate } from "@co-think/storage";
import { OperationalReportBuilder, TrendBuilder, insightNotes, renderReportMarkdown, periodAround } from "@co-think/reporting";

const NOW = "2026-11-15T12:00:00.000Z";

function setup() {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  return { db, reports: new OperationalReportBuilder(db), trends: new TrendBuilder(db) };
}

describe("trend reporting", () => {
  it("compares against the equal-length window before the period", () => {
    const { trends } = setup();
    const period = periodAround(NOW, 7);
    const trend = trends.build(period);
    expect(trend.current.periodEnd).toBe(period.end);
    expect(trend.previous.periodEnd).toBe(period.start);
    expect(trend.deltas.length).toBeGreaterThan(10);
  });

  it("computes exact deltas and null percentages when the previous period was zero", () => {
    const { trends } = setup();
    const trend = trends.build(periodAround(NOW, 7));
    const knowledge = trend.deltas.find((delta) => delta.metric === "knowledgeAdded");
    expect(knowledge).toBeDefined();
    expect(knowledge?.previous).toBe(0);
    expect(knowledge?.changePct).toBeNull();
  });

  it("flat metrics are marked flat", () => {
    const { trends } = setup();
    const trend = trends.build(periodAround(NOW, 7));
    for (const delta of trend.deltas) {
      if (delta.change === 0) {
        expect(delta.direction).toBe("flat");
      }
    }
  });
});

describe("insight notes", () => {
  function report(overrides: Partial<Parameters<typeof insightNotes>[0]> = {}): Parameters<typeof insightNotes>[0] {
    return {
      periodStart: NOW,
      periodEnd: NOW,
      runsCompleted: 4,
      runsFailed: 0,
      runsActive: 0,
      actionsExecuted: 6,
      actionsDenied: 0,
      approvalsRequested: 4,
      approvalsGranted: 4,
      artifactsCreated: 3,
      goalsAdvanced: 2,
      commitmentsKept: 2,
      commitmentsMissed: 0,
      attentionSurfaced: 3,
      attentionDismissed: 1,
      knowledgeAdded: 5,
      byDay: [],
      ...overrides,
    };
  }

  it("a low approval rate is a watch note", () => {
    const notes = insightNotes(report({ approvalsRequested: 5, approvalsGranted: 1 }));
    expect(notes.some((note) => note.id === "approval-rate-low")).toBe(true);
  });

  it("missed commitments escalate with count", () => {
    const one = insightNotes(report({ commitmentsMissed: 1 }));
    expect(one.find((note) => note.id === "commitments-missed")?.severity).toBe("watch");
    const many = insightNotes(report({ commitmentsMissed: 4 }));
    expect(many.find((note) => note.id === "commitments-missed")?.severity).toBe("alert");
  });

  it("a heavy denied share is a watch note", () => {
    const notes = insightNotes(report({ actionsExecuted: 1, actionsDenied: 3 }));
    expect(notes.some((note) => note.id === "denied-actions")).toBe(true);
  });

  it("elevated failures are an alert", () => {
    const notes = insightNotes(report({ runsCompleted: 1, runsFailed: 2 }));
    expect(notes.find((note) => note.id === "run-failures")?.severity).toBe("alert");
  });

  it("a silent radar with advancing goals is informational", () => {
    const notes = insightNotes(report({ attentionSurfaced: 0, attentionDismissed: 0 }));
    expect(notes.some((note) => note.id === "radar-silent")).toBe(true);
  });

  it("trend deltas become notes only for interesting metrics", () => {
    const { trends } = setup();
    const trend = trends.build(periodAround(NOW, 7));
    const notes = insightNotes(report(), trend);
    for (const note of notes.filter((entry) => entry.id.startsWith("trend-"))) {
      expect(["runsFailed", "commitmentsMissed", "actionsDenied", "attentionDismissed", "knowledgeAdded"]).toContain(
        note.cites[0],
      );
    }
  });

  it("a healthy period still says something", () => {
    const notes = insightNotes(report());
    expect(notes.some((note) => note.id === "all-quiet")).toBe(true);
  });
});

describe("markdown digest", () => {
  it("renders totals, trend and notes; by-day appears when there is data", () => {
    const { reports, trends } = setup();
    const period = periodAround(NOW, 7);
    const report = reports.build(period);
    const trend = trends.build(period);
    const notes = insightNotes(report, trend);
    const markdown = renderReportMarkdown(report, { trend, notes });
    expect(markdown).toContain("# Operations");
    expect(markdown).toContain("| Metric | Value |");
    expect(markdown).toContain("## Change vs. previous period");
    expect(markdown).toContain("## Notes");
    if (report.byDay.length > 0) {
      expect(markdown).toContain("## By day");
    }
  });

  it("omits optional sections when not provided", () => {
    const { reports } = setup();
    const markdown = renderReportMarkdown(reports.build(periodAround(NOW, 7)));
    expect(markdown).not.toContain("## Change vs. previous period");
    expect(markdown).not.toContain("## Notes");
  });
});
