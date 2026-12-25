/**
 * Trend reporting: compare a period against the preceding period of the
 * same length. Every delta is computed from stored records on both sides —
 * no counters, no estimates.
 */

import type { OperationalReport } from "@co-think/contracts";
import type { SqliteDatabase } from "@co-think/storage";
import type { ReportPeriod } from "./operations.js";
import { OperationalReportBuilder } from "./operations.js";

export interface TrendReport {
  readonly current: OperationalReport;
  readonly previous: OperationalReport;
  readonly deltas: readonly MetricDelta[];
}

export interface MetricDelta {
  readonly metric: string;
  readonly label: string;
  readonly current: number;
  readonly previous: number;
  readonly change: number;
  /** Null when the previous period was zero (no meaningful percentage). */
  readonly changePct: number | null;
  readonly direction: "up" | "down" | "flat";
}

const METRICS: readonly { readonly key: keyof OperationalReport; readonly label: string }[] = [
  { key: "runsCompleted", label: "runs completed" },
  { key: "runsFailed", label: "runs failed" },
  { key: "actionsExecuted", label: "actions executed" },
  { key: "actionsDenied", label: "actions denied" },
  { key: "approvalsRequested", label: "approvals requested" },
  { key: "approvalsGranted", label: "approvals granted" },
  { key: "artifactsCreated", label: "artifacts created" },
  { key: "goalsAdvanced", label: "goals advanced" },
  { key: "commitmentsKept", label: "commitments kept" },
  { key: "commitmentsMissed", label: "commitments missed" },
  { key: "attentionSurfaced", label: "suggestions surfaced" },
  { key: "attentionDismissed", label: "suggestions dismissed" },
  { key: "knowledgeAdded", label: "facts recorded" },
];

export class TrendBuilder {
  private readonly reports: OperationalReportBuilder;

  constructor(db: SqliteDatabase) {
    this.reports = new OperationalReportBuilder(db);
  }

  /**
   * The period [start, end] compared against the equal-length window directly
   * before it. Deltas are exact integers; percentages are rounded to whole
   * numbers and null when the previous value was zero.
   */
  build(period: ReportPeriod): TrendReport {
    const startMs = Date.parse(period.start);
    const endMs = Date.parse(period.end);
    const span = Math.max(1, endMs - startMs);
    const previous: ReportPeriod = {
      start: new Date(startMs - span).toISOString(),
      end: period.start,
    };
    const current = this.reports.build(period);
    const prior = this.reports.build(previous);
    const deltas: MetricDelta[] = METRICS.map(({ key, label }) => {
      const now = Number(current[key]);
      const before = Number(prior[key]);
      const change = now - before;
      return {
        metric: key,
        label,
        current: now,
        previous: before,
        change,
        changePct: before === 0 ? null : Math.round((change / before) * 100),
        direction: change > 0 ? "up" : change < 0 ? "down" : "flat",
      };
    });
    return { current, previous: prior, deltas };
  }
}
