/**
 * Deterministic insight notes over operational reports.
 *
 * Each note is a rule with an explicit threshold and a metric citation —
 * never a model call. The notes say what changed and why it might matter,
 * and they are the same for every reader of the same database.
 */

import type { OperationalReport } from "@co-think/contracts";
import type { MetricDelta, TrendReport } from "./trends.js";

export type InsightSeverity = "info" | "watch" | "alert";

export interface InsightNote {
  readonly id: string;
  readonly severity: InsightSeverity;
  readonly title: string;
  readonly detail: string;
  /** The metrics this observation is derived from. */
  readonly cites: readonly string[];
}

export function insightNotes(report: OperationalReport, trend: TrendReport | null = null): readonly InsightNote[] {
  const notes: InsightNote[] = [];

  const approvalRate =
    report.approvalsRequested > 0 ? report.approvalsGranted / report.approvalsRequested : null;
  if (approvalRate !== null && approvalRate < 0.5 && report.approvalsRequested >= 3) {
    notes.push({
      id: "approval-rate-low",
      severity: "watch",
      title: "Most approvals are being declined",
      detail: `${report.approvalsGranted} of ${report.approvalsRequested} approval requests were granted in this period. Repeated declines usually mean the proposed actions miss what you actually want.`,
      cites: ["approvalsRequested", "approvalsGranted"],
    });
  }

  if (report.commitmentsMissed > 0) {
    notes.push({
      id: "commitments-missed",
      severity: report.commitmentsMissed >= 3 ? "alert" : "watch",
      title: `${report.commitmentsMissed} commitment${report.commitmentsMissed === 1 ? "" : "s"} missed`,
      detail:
        report.commitmentsKept > 0
          ? `${report.commitmentsKept} were kept in the same period. Missed commitments carry evidence-backed drift signals you can review on Home.`
          : "Nothing was kept in this period. The drift sentinel has the details per commitment.",
      cites: ["commitmentsMissed", "commitmentsKept"],
    });
  }

  const deniedShare =
    report.actionsExecuted + report.actionsDenied > 0
      ? report.actionsDenied / (report.actionsExecuted + report.actionsDenied)
      : null;
  if (deniedShare !== null && deniedShare > 0.3 && report.actionsDenied >= 2) {
    notes.push({
      id: "denied-actions",
      severity: "watch",
      title: "A large share of proposed actions were denied",
      detail: `${report.actionsDenied} of ${report.actionsExecuted + report.actionsDenied} proposed actions were denied or rejected. If this keeps happening, the plans may be over-scoped for your grants.`,
      cites: ["actionsExecuted", "actionsDenied"],
    });
  }

  if (report.runsFailed > 0 && report.runsCompleted + report.runsFailed > 0) {
    const failureRate = report.runsFailed / (report.runsCompleted + report.runsFailed);
    if (failureRate > 0.25) {
      notes.push({
        id: "run-failures",
        severity: "alert",
        title: "Run failures are elevated",
        detail: `${report.runsFailed} of ${report.runsCompleted + report.runsFailed} finished runs failed. Recovery cards and the receipts tab hold the exact failure points.`,
        cites: ["runsFailed", "runsCompleted"],
      });
    }
  }

  if (report.attentionSurfaced === 0 && report.attentionDismissed === 0 && report.goalsAdvanced > 0) {
    notes.push({
      id: "radar-silent",
      severity: "info",
      title: "The radar surfaced nothing this period",
      detail:
        "Goals advanced without suggestions. That can be healthy focus — or a sign the attention policy is too tight for how your sources change.",
      cites: ["attentionSurfaced", "attentionDismissed", "goalsAdvanced"],
    });
  }

  if (trend !== null) {
    for (const delta of notableDeltas(trend.deltas)) {
      notes.push({
        id: `trend-${delta.metric}`,
        severity: "info",
        title: `${delta.label} ${delta.direction === "up" ? "rose" : "fell"} versus the previous period`,
        detail:
          delta.changePct === null
            ? `${delta.previous} before, ${delta.current} now.`
            : `${delta.previous} before, ${delta.current} now (${delta.changePct > 0 ? "+" : ""}${delta.changePct}%).`,
        cites: [delta.metric],
      });
    }
  }

  if (notes.length === 0) {
    notes.push({
      id: "all-quiet",
      severity: "info",
      title: "Nothing needs attention in this period",
      detail: "Every tracked metric is inside its normal range. The full numbers are in the tables below.",
      cites: [],
    });
  }
  return notes;
}

/** Deltas worth mentioning: any non-flat change on an interesting metric. */
function notableDeltas(deltas: readonly MetricDelta[]): readonly MetricDelta[] {
  const interesting = new Set([
    "runsFailed",
    "commitmentsMissed",
    "actionsDenied",
    "attentionDismissed",
    "knowledgeAdded",
  ]);
  return deltas.filter((delta) => delta.direction !== "flat" && interesting.has(delta.metric)).slice(0, 4);
}
