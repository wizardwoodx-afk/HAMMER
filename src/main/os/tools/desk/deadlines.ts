/**
 * SelfImpulse OS — tools/desk/deadlines
 *
 * The deadline cluster — `deadlines` table. `deadline_risk_scan` cross-checks
 * every deadline against today (system clock) AND its dependency chain: near
 * deadlines escalate severity (≤3d → critical, ≤7d → at least warn, past due
 * → critical), and dependencies landing after their dependent earn a
 * 'no slack' note; near-term items get 'timeline leaves no review time'
 * notes. `deadline_create` registers a new hard deadline with optional
 * dependencies.
 */

import { newId } from "@/main/os/kernel/ids";
import { parseIsoMs } from "@/main/os/kernel/clock";
import type { Deadline, DeadlineSeverity } from "@/main/os/schemas/desk";
import { z } from "zod";
import { zId, zIso } from "@/main/os/schemas/zod";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { deskNow, errDesk, guardedRun, okDesk } from "./support";

const SEVERITIES = ["info", "warn", "critical"] as const satisfies readonly DeadlineSeverity[];

const SEVERITY_RANK: Record<DeadlineSeverity, number> = { info: 0, warn: 1, critical: 2 };

/** Escalated severity from days-left (never de-escalates the base level). */
function escalatedSeverity(base: DeadlineSeverity, daysLeft: number): DeadlineSeverity {
  let computed = base;
  if (daysLeft <= 3 || daysLeft < 0) computed = "critical";
  else if (daysLeft <= 7 && SEVERITY_RANK[computed] < SEVERITY_RANK.warn) computed = "warn";
  return computed;
}

/* ---------------------------------------------------------------- */
/* deadline_risk_scan                                                 */
/* ---------------------------------------------------------------- */

const DeadlineRiskScanInput = z
  .object({
    horizonDays: z.number().int().min(1).max(180).optional(),
    includeDone: z.boolean().optional(),
  })
  .passthrough();
type DeadlineRiskScanArgs = z.infer<typeof DeadlineRiskScanInput>;

/**
 * `deadline_risk_scan` — cross-check deadlines vs today + dependencies;
 * returns per-item severity escalation, days left and human notes ('timeline
 * leaves no review time', 'no slack between dependent steps'). Level `free`
 * (seed).
 */
const deadlineRiskScan: ToolDef<DeadlineRiskScanArgs> = {
  name: "deadline_risk_scan",
  title: "Deadline risk scan",
  description:
    "Scan deadlines against today's date and their dependencies; escalates severity for " +
    "near-term and overdue items and surfaces review-time notes.",
  space: "desk",
  level: "free",
  reversible: true,
  input: DeadlineRiskScanInput,
  preview: (args) => ({
    headline: `Scan deadline risk over the next ${args.horizonDays ?? 14} days`,
    recipient: null,
    amountOrCount: "deadline scan",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("deadline_risk_scan", async () => {
      const deadlines = tctx.store.table<Deadline>("deadlines");
      const horizon = args.horizonDays ?? 14;
      const nowMs = parseIsoMs(deskNow()) ?? 0;
      const all = await deadlines.find({ where: { space: "desk" } });
      const byId = new Map(all.map((row) => [row.id, row]));

      const items: Array<Record<string, unknown>> = [];
      const notes: string[] = [];
      for (const deadline of all) {
        const dueMs = parseIsoMs(deadline.dueAt) ?? 0;
        const daysLeft = Math.ceil((dueMs - nowMs) / 86_400_000);
        if (daysLeft > horizon) continue;
        const severity = escalatedSeverity(deadline.severity, daysLeft);
        const escalated = severity !== deadline.severity;
        items.push({
          id: deadline.id,
          label: deadline.label,
          dueAt: deadline.dueAt,
          severity,
          baseSeverity: deadline.severity,
          escalated,
          daysLeft,
          dependsOn: deadline.dependsOn,
        });
        if (daysLeft < 0) notes.push(`${deadline.label}: overdue by ${-daysLeft}d — today beats planning.`);
        if (daysLeft >= 0 && daysLeft <= 2) notes.push(`${deadline.label}: ${daysLeft}d left — timeline leaves no review time.`);
        for (const dep of deadline.dependsOn) {
          const depRow = byId.get(dep);
          if (depRow === undefined) {
            notes.push(`${deadline.label}: dependency '${dep}' is missing — check the board.`);
          } else if ((parseIsoMs(depRow.dueAt) ?? 0) > dueMs) {
            notes.push(`${deadline.label} depends on '${depRow.label}' which lands after it — no slack.`);
          }
        }
      }

      const critical = items.filter((item) => item.severity === "critical").length;
      const atRisk = items.length;
      const summary =
        atRisk === 0
          ? `deadline scan (${horizon}d horizon): nothing at risk`
          : `deadline scan (${horizon}d horizon): ${atRisk} deadline(s) in window, ${critical} critical${notes.length > 0 ? ` — ${notes[0]}` : ""}`;
      return okDesk(summary, {
        scanned: all.length,
        horizonDays: horizon,
        atRisk,
        critical,
        items,
        notes,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* deadline_create                                                    */
/* ---------------------------------------------------------------- */

const DeadlineCreateInput = z
  .object({
    label: z.string().min(1),
    dueAt: zIso,
    severity: z.enum(SEVERITIES).optional(),
    projectId: zId.nullable().optional(),
    dependsOn: z.array(zId).optional(),
  })
  .passthrough();
type DeadlineCreateArgs = z.infer<typeof DeadlineCreateInput>;

/**
 * `deadline_create` — register a hard deadline (severity + dependency ids).
 * The risk scan picks it up on the next pass. Level `notify`.
 */
const deadlineCreate: ToolDef<DeadlineCreateArgs> = {
  name: "deadline_create",
  title: "Deadline create",
  description: "Create a hard deadline with severity and dependency edges for the risk scan.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: DeadlineCreateInput,
  preview: (args) => ({
    headline: `Set deadline '${args.label}' for ${args.dueAt}`,
    recipient: null,
    amountOrCount: "1 deadline",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("deadline_create", async () => {
      const deadlines = tctx.store.table<Deadline>("deadlines");
      const deadline: Deadline = {
        id: newId.deadlineId(),
        userId: tctx.ctx.userId,
        space: "desk",
        projectId: args.projectId ?? null,
        label: args.label,
        dueAt: args.dueAt,
        severity: args.severity ?? "info",
        dependsOn: args.dependsOn ?? [],
        createdAt: deskNow(),
      };
      await deadlines.put(deadline);
      return okDesk(`deadline '${deadline.label}' set for ${deadline.dueAt} (${deadline.id}, ${deadline.severity})`, {
        deadlineId: deadline.id,
        severity: deadline.severity,
        dependsOn: deadline.dependsOn.length,
      });
    }),
};

/** The deadlines cluster. */
export const DEADLINES_TOOLS: readonly ToolDef[] = [deadlineRiskScan, deadlineCreate];
