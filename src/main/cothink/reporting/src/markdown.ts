/**
 * Markdown rendering of operational reports.
 *
 * The digest is what the Report panel shows and what a handoff capsule can
 * carry: plain Markdown, no interactive state, readable in SelfImpulse.
 */

import type { OperationalReport } from "@co-think/contracts";
import type { InsightNote } from "./insights.js";
import type { TrendReport } from "./trends.js";

export function renderReportMarkdown(
  report: OperationalReport,
  options: { readonly trend?: TrendReport | null; readonly notes?: readonly InsightNote[] } = {},
): string {
  const lines: string[] = [];
  lines.push(`# Operations ${report.periodStart.slice(0, 10)} → ${report.periodEnd.slice(0, 10)}`);
  lines.push("");

  if (options.notes !== undefined && options.notes.length > 0) {
    lines.push("## Notes");
    for (const note of options.notes) {
      const marker = note.severity === "alert" ? "⚠️" : note.severity === "watch" ? "👀" : "·";
      lines.push(`- ${marker} **${note.title}** — ${note.detail}`);
    }
    lines.push("");
  }

  lines.push("## Totals");
  lines.push("");
  lines.push("| Metric | Value |");
  lines.push("| --- | ---: |");
  for (const [label, value] of reportRows(report)) {
    lines.push(`| ${label} | ${value} |`);
  }
  lines.push("");

  if (options.trend !== undefined && options.trend !== null) {
    lines.push("## Change vs. previous period");
    lines.push("");
    lines.push("| Metric | Previous | Current | Change |");
    lines.push("| --- | ---: | ---: | ---: |");
    for (const delta of options.trend.deltas) {
      const change =
        delta.direction === "flat"
          ? "—"
          : `${delta.change > 0 ? "+" : ""}${delta.change}${delta.changePct === null ? "" : ` (${delta.changePct > 0 ? "+" : ""}${delta.changePct}%)`}`;
      lines.push(`| ${delta.label} | ${delta.previous} | ${delta.current} | ${change} |`);
    }
    lines.push("");
  }

  if (report.byDay.length > 0) {
    lines.push("## By day");
    lines.push("");
    lines.push("| Day | Runs | Actions | Artifacts |");
    lines.push("| --- | ---: | ---: | ---: |");
    for (const day of report.byDay) {
      lines.push(`| ${day.day} | ${day.runs} | ${day.actions} | ${day.artifacts} |`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

function reportRows(report: OperationalReport): readonly (readonly [string, number])[] {
  return [
    ["Runs completed", report.runsCompleted],
    ["Runs failed", report.runsFailed],
    ["Runs active", report.runsActive],
    ["Actions executed", report.actionsExecuted],
    ["Actions denied", report.actionsDenied],
    ["Approvals requested", report.approvalsRequested],
    ["Approvals granted", report.approvalsGranted],
    ["Artifacts created", report.artifactsCreated],
    ["Goals advanced", report.goalsAdvanced],
    ["Commitments kept", report.commitmentsKept],
    ["Commitments missed", report.commitmentsMissed],
    ["Suggestions surfaced", report.attentionSurfaced],
    ["Suggestions dismissed", report.attentionDismissed],
    ["Facts recorded", report.knowledgeAdded],
  ];
}
