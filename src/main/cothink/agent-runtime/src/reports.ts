/**
 * Export/report generators (blueprint §8.2 release gates, §17): audit
 * exports, run reports (markdown), usage summaries, and CSV extracts —
 * all rendered from durable state, all redacted.
 */

import { nowIso, type RunEventEnvelope } from "@co-think/contracts";
import { redactText } from "@co-think/policy";
import type { EventStore, RunRepository, PlanVersionRepository, InvocationRepository, UsageRepository } from "@co-think/storage";

export interface ReportDeps {
  readonly runs: RunRepository;
  readonly events: EventStore;
  readonly plans: PlanVersionRepository;
  readonly invocations: InvocationRepository;
  readonly usage: UsageRepository;
}

export interface RunReport {
  readonly runId: string;
  readonly markdown: string;
  readonly eventCount: number;
  readonly generatedAt: string;
}

export class ReportService {
  private readonly deps: ReportDeps;
  private readonly redactionLevel: "minimal" | "standard" | "strict";

  constructor(deps: ReportDeps, redactionLevel: "minimal" | "standard" | "strict" = "standard") {
    this.deps = deps;
    this.redactionLevel = redactionLevel;
  }

  /** Full run report as markdown (redacted). */
  runReport(runId: string): RunReport | null {
    const run = this.deps.runs.get(runId);
    if (run === null) {
      return null;
    }
    const events = this.deps.events.readAll(runId);
    const plans = this.deps.plans.listAll(runId);
    const invocations = this.deps.invocations.listForRun(runId);
    const usage = this.deps.usage.totalsForRun(runId);

    const lines: string[] = [];
    lines.push(`# Run report`);
    lines.push("");
    lines.push(`- **Run**: \`${runId}\``);
    lines.push(`- **Title**: ${redactText(run.title, this.redactionLevel)}`);
    lines.push(`- **Status**: ${run.status}`);
    lines.push(`- **Created**: ${run.createdAt}`);
    lines.push(`- **Updated**: ${run.updatedAt}`);
    lines.push(`- **Goal**: ${redactText(run.goal, this.redactionLevel)}`);
    lines.push("");
    lines.push(`## Budget`);
    lines.push("");
    lines.push(`| Resource | Used | Limit |`);
    lines.push(`|---|---:|---:|`);
    lines.push(`| Tool calls | ${invocations.length} | ${run.budget.maxToolCalls} |`);
    lines.push(`| Model calls | ${usage.calls} | ${run.budget.maxModelCalls} |`);
    lines.push(`| Tokens (in+out) | ${usage.inputTokens + usage.outputTokens} | — |`);
    lines.push(`| Cost (micros) | ${usage.costMicros ?? "n/a"} | ${run.budget.maxCostMicros ?? "n/a"} |`);
    lines.push("");

    if (plans.length > 0) {
      const latest = plans[plans.length - 1]!;
      lines.push(`## Plan (revision ${latest.revision})`);
      lines.push("");
      lines.push(`Changes: ${redactText(latest.meta.changeSummary, this.redactionLevel)}`);
      lines.push("");
    }

    lines.push(`## Tool invocations`);
    lines.push("");
    if (invocations.length === 0) {
      lines.push(`_None._`);
    } else {
      lines.push(`| Tool | Status | Attempts | Bytes |`);
      lines.push(`|---|---|---:|---:|`);
      for (const invocation of invocations) {
        lines.push(`| ${invocation.toolId} | ${invocation.status} | ${invocation.attempt} | ${invocation.outputBytes} |`);
      }
    }
    lines.push("");

    lines.push(`## Event trace`);
    lines.push("");
    lines.push(`| Seq | At | Type | Summary |`);
    lines.push(`|---:|---|---|---|`);
    for (const event of events) {
      lines.push(`| ${event.seq} | ${event.recordedAt.slice(11, 19)} | ${event.type} | ${redactText(eventSummary(event), this.redactionLevel).slice(0, 160)} |`);
    }
    lines.push("");
    lines.push(`_Generated ${nowIso()} · redaction level: ${this.redactionLevel}_`);

    return {
      runId,
      markdown: lines.join("\n"),
      eventCount: events.length,
      generatedAt: nowIso(),
    };
  }

  /** CSV extract of tool invocations for spreadsheet analysis. */
  invocationsCsv(runId: string): string {
    const rows = this.deps.invocations.listForRun(runId);
    const header = `tool,status,attempt,started_at,finished_at,output_bytes,error_code`;
    const body = rows
      .map((row) =>
        [
          row.toolId,
          row.status,
          String(row.attempt),
          row.startedAt,
          row.finishedAt ?? "",
          String(row.outputBytes),
          row.errorCode ?? "",
        ]
          .map((cell) => (cell.includes(",") || cell.includes('"') ? `"${cell.replace(/"/gu, '""')}"` : cell))
          .join(","),
      )
      .join("\n");
    return `${header}\n${body}\n`;
  }

  /** Audit export: every security-relevant event across runs, as JSONL. */
  auditExport(runIds: readonly string[] | null): string {
    const ids = runIds ?? this.deps.runs.list(1000, false).map((run) => run.id);
    const securityTypes = new Set([
      "approval.requested", "approval.granted", "approval.rejected", "approval.expired", "approval.consumed",
      "action.denied", "action.authorized", "run.cancel-requested", "run.interrupted", "run.reconciled",
      "contract.updated", "security.injection-flagged", "grant.granted", "grant.revoked",
    ]);
    const lines: string[] = [];
    for (const runId of ids) {
      for (const event of this.deps.events.readAll(runId)) {
        if (!securityTypes.has(event.type)) {
          continue;
        }
        lines.push(JSON.stringify({
          runId,
          seq: event.seq,
          type: event.type,
          at: event.recordedAt,
          payload: JSON.parse(redactText(JSON.stringify(event.payload), this.redactionLevel)),
        }));
      }
    }
    return lines.join("\n");
  }

  /** Aggregate usage summary across all runs (markdown). */
  usageSummary(): string {
    const runs = this.deps.runs.list(1000, false);
    let calls = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    for (const run of runs) {
      const usage = this.deps.usage.totalsForRun(run.id);
      calls += usage.calls;
      inputTokens += usage.inputTokens;
      outputTokens += usage.outputTokens;
    }
    return [
      `# Usage summary`,
      ``,
      `- Runs: ${runs.length}`,
      `- Model calls: ${calls}`,
      `- Input tokens: ${inputTokens}`,
      `- Output tokens: ${outputTokens}`,
      `- Generated: ${nowIso()}`,
    ].join("\n");
  }
}

function eventSummary(event: RunEventEnvelope): string {
  const payload = event.payload as Record<string, unknown>;
  switch (event.type) {
    case "run.status-changed":
      return `${String(payload.from)} → ${String(payload.to)}`;
    case "action.proposed":
      return String(payload.toolId ?? "");
    case "action.denied":
      return `${String(payload.code)}: ${String(payload.reason ?? "")}`;
    case "tool.invocation.completed":
      return String(payload.status ?? "");
    case "approval.requested":
      return String(payload.verb ?? "");
    default:
      return "";
  }
}
