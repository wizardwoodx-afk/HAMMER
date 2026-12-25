import { describe, expect, it } from "vitest";
import { openAndMigrate, type OperationalReport } from "@co-think/storage";
import {
  comparePeriod,
  compareReports,
  classifyTrend,
  METRIC_DIRECTION,
  reportDigest,
  reportHealth,
  formatReportDigest,
  periodAround,
  type MetricDelta
} from "@co-think/reporting";

const NOW = "2026-11-15T12:00:00.000Z";

function report(overrides: Partial<OperationalReport> = {}): OperationalReport {
  return {
    periodStart: "2026-11-08T12:00:00.000Z",
    periodEnd: "2026-11-15T12:00:00.000Z",
    runsCompleted: 0,
    runsFailed: 0,
    runsActive: 0,
    actionsExecuted: 0,
    actionsDenied: 0,
    approvalsRequested: 0,
    approvalsGranted: 0,
    artifactsCreated: 0,
    goalsAdvanced: 0,
    commitmentsKept: 0,
    commitmentsMissed: 0,
    attentionSurfaced: 0,
    attentionDismissed: 0,
    knowledgeAdded: 0,
    byDay: [],
    ...overrides
  };
}

describe("report health", () => {
  it("scores a quiet period as 100 and grades it quiet", () => {
    const health = reportHealth(report());
    expect(health.score).toBe(100);
    expect(health.grade).toBe("quiet");
    expect(health.factors.every((factor) => factor.value === null)).toBe(true);
  });

  it("computes a deterministic weighted score from stored counts", () => {
    const health = reportHealth(
      report({
        runsCompleted: 10,
        runsFailed: 0,
        actionsExecuted: 8,
        actionsDenied: 2,
        approvalsRequested: 4,
        approvalsGranted: 4,
        commitmentsKept: 3,
        commitmentsMissed: 1,
        attentionSurfaced: 5,
        attentionDismissed: 2,
        knowledgeAdded: 6
      })
    );
    // run 30 + action 16 + approval 20 + commitment 15 + throughput 9 = 90
    expect(health.score).toBe(90);
    expect(health.grade).toBe("healthy");
    expect(health.factors.find((factor) => factor.id === "run-success")?.points).toBe(30);
    expect(health.factors.find((factor) => factor.id === "throughput")?.points).toBe(9);
  });

  it("grades a fully failing period as strained", () => {
    const health = reportHealth(
      report({
        runsFailed: 5,
        actionsDenied: 5,
        approvalsRequested: 5,
        approvalsGranted: 0,
        commitmentsMissed: 5
      })
    );
    expect(health.score).toBe(0);
    expect(health.grade).toBe("strained");
  });

  it("re-weights over factors that actually had data", () => {
    // Runs and actions both have data and score perfectly; approvals and
    // commitments have none, so their 40 points are re-weighted away.
    const health = reportHealth(report({ runsCompleted: 5, actionsExecuted: 20 }));
    expect(health.score).toBe(100);
    expect(health.summary).toContain("re-weighted");
    expect(health.factors.filter((factor) => factor.value === null)).toHaveLength(2);
    expect(health.factors.find((factor) => factor.id === "approval-grant")?.value).toBeNull();
    expect(health.factors.find((factor) => factor.id === "commitment-keep")?.value).toBeNull();
  });

  it("is the same for every reader of the same report", () => {
    const input = report({ runsCompleted: 3, runsFailed: 1, commitmentsKept: 2 });
    expect(reportHealth(input)).toEqual(reportHealth(input));
  });
});

describe("report digest", () => {
  it("renders a quiet period headline", () => {
    const digest = reportDigest(report());
    expect(digest.headline).toContain("quiet");
    expect(digest.asText).toContain("0 runs completed");
  });

  it("renders a health headline and full sentences", () => {
    const digest = reportDigest(
      report({
        runsCompleted: 10,
        runsFailed: 1,
        actionsExecuted: 8,
        actionsDenied: 2,
        approvalsRequested: 4,
        approvalsGranted: 3,
        commitmentsKept: 3,
        commitmentsMissed: 1
      })
    );
    expect(digest.headline).toContain("health");
    expect(digest.sentences.length).toBeGreaterThan(4);
    expect(formatReportDigest(report({ runsCompleted: 1 }))).toContain("run completed");
  });

  it("mentions artifacts only when there are any", () => {
    const without = reportDigest(report({ runsCompleted: 1 }));
    expect(without.asText).not.toContain("artifact");
    const withArtifacts = reportDigest(report({ runsCompleted: 1, artifactsCreated: 3 }));
    expect(withArtifacts.asText).toContain("3 artifacts");
  });
});

describe("period comparison", () => {
  const delta = (
    metric: string,
    current: number,
    previous: number
  ): MetricDelta => ({
    metric,
    label: metric,
    current,
    previous,
    change: current - previous,
    changePct: previous === 0 ? null : Math.round(((current - previous) / previous) * 100),
    direction: current > previous ? "up" : current < previous ? "down" : "flat"
  });

  it("reads a rise in a lower-good metric as a regression", () => {
    const comparison = classifyTrend({
      current: report({ runsFailed: 4 }),
      previous: report({ runsFailed: 1 }),
      deltas: [delta("runsFailed", 4, 1)]
    });
    expect(comparison.regressed).toHaveLength(1);
    expect(comparison.net).toBe("regressed");
  });

  it("reads a rise in a higher-good metric as an improvement", () => {
    const comparison = classifyTrend({
      current: report({ runsCompleted: 10 }),
      previous: report({ runsCompleted: 5 }),
      deltas: [delta("runsCompleted", 10, 5)]
    });
    expect(comparison.improved).toHaveLength(1);
    expect(comparison.net).toBe("improved");
  });

  it("keeps neutral metrics out of the improved/regressed reading", () => {
    const comparison = classifyTrend({
      current: report({ approvalsRequested: 9 }),
      previous: report({ approvalsRequested: 2 }),
      deltas: [delta("approvalsRequested", 9, 2)]
    });
    expect(comparison.improved).toHaveLength(0);
    expect(comparison.regressed).toHaveLength(0);
    expect(comparison.net).toBe("flat");
  });

  it("compares two reports without a database", () => {
    const comparison = compareReports(
      report({ runsCompleted: 10, runsFailed: 0 }),
      report({ runsCompleted: 5, runsFailed: 5 })
    );
    expect(comparison.net).toBe("improved");
    expect(comparison.improvedCount).toBeGreaterThanOrEqual(2);
    expect(METRIC_DIRECTION["runsFailed"]).toBe("lower-good");
  });

  it("builds a comparison from the database for a period", () => {
    const db = openAndMigrate({ path: ":memory:" }, NOW);
    const comparison = comparePeriod(db, periodAround(NOW, 7));
    // An empty database: every metric is flat, nothing regressed.
    expect(comparison.net).toBe("flat");
    expect(comparison.regressedCount).toBe(0);
    expect(comparison.flat.length).toBeGreaterThan(10);
  });
});