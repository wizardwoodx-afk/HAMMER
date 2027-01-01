"use client";

/* ============================================================================
   GOALS module — shared vocabulary
   ----------------------------------------------------------------------------
   Local primitives and pure helpers for the goals module, speaking the
   GoalGraph service's own record shape (GoalRecordView): status grouping
   (Active / Done / Abandoned), outcome-criterion kinds, newest-updated
   ordering, and the small meta atoms the rows and expanded detail share.
   Nothing here reaches outside the module's own folder.
   ========================================================================= */

import type { GoalRecordView, OutcomeCriterionKindView } from "@shared/types";
import { StatusBadge } from "@/components/os/primitives";
import { cn } from "@/lib/utils";

/* ————————————————————————————————————————————————————————
   Outcome criterion vocabulary
   ———————————————————————————————————————————————————————— */

export const CRITERION_KIND_LABELS: Record<OutcomeCriterionKindView, string> = {
  manual: "Manual check",
  test: "Test",
  "file-exists": "File exists",
  command: "Command",
};

/** The creation panel's kind select, in display order. */
export const CRITERION_KIND_OPTIONS: Array<{
  value: OutcomeCriterionKindView;
  label: string;
}> = [
  { value: "manual", label: CRITERION_KIND_LABELS.manual },
  { value: "test", label: CRITERION_KIND_LABELS.test },
  { value: "file-exists", label: CRITERION_KIND_LABELS["file-exists"] },
  { value: "command", label: CRITERION_KIND_LABELS.command },
];

/** A target is only meaningful (and only required) off the manual kind. */
export function criterionNeedsTarget(kind: OutcomeCriterionKindView): boolean {
  return kind !== "manual";
}

export function targetPlaceholder(kind: OutcomeCriterionKindView): string {
  switch (kind) {
    case "file-exists":
      return "File path — e.g. report.md";
    case "test":
      return "Test command — e.g. npm test";
    case "command":
      return "Command line — e.g. npm run build";
    default:
      return "";
  }
}

/* ————————————————————————————————————————————————————————
   Status vocabulary
   ———————————————————————————————————————————————————————— */

export interface GoalGroup {
  id: "active" | "done" | "abandoned";
  label: string;
  /** the honest one-liner under each group heading */
  hint: string;
  statuses: GoalRecordView["status"][];
}

export const GOAL_GROUPS: GoalGroup[] = [
  {
    id: "active",
    label: "Active",
    hint: "in flight — work still owes its definition of done",
    statuses: ["active"],
  },
  {
    id: "done",
    label: "Done",
    hint: "achieved — the definition of done was met",
    statuses: ["achieved"],
  },
  {
    id: "abandoned",
    label: "Abandoned",
    hint: "set down on purpose",
    statuses: ["abandoned"],
  },
];

export function goalStatusLabel(status: GoalRecordView["status"]): string {
  switch (status) {
    case "active":
      return "Active";
    case "achieved":
      return "Done";
    case "abandoned":
      return "Abandoned";
  }
}

/** The status pill, in the shell primitive's tones but the goal's words. */
export function GoalStatusPill({
  status,
  className,
}: {
  status: GoalRecordView["status"];
  className?: string;
}) {
  const toneStatus =
    status === "active" ? "in_progress" : status === "achieved" ? "done" : "closed";
  return (
    <StatusBadge status={toneStatus} label={goalStatusLabel(status)} className={className} />
  );
}

/* ————————————————————————————————————————————————————————
   Ordering + counts
   ———————————————————————————————————————————————————————— */

/** Newest-updated first; ISO stamps compare lexicographically. */
export function byUpdatedDesc(a: GoalRecordView, b: GoalRecordView): number {
  const aAt = a.updatedAt || a.createdAt;
  const bAt = b.updatedAt || b.createdAt;
  return bAt.localeCompare(aAt);
}

/** "3 outcome criteria" — the count line when no definition of done is written. */
export function criteriaCountLabel(count: number): string {
  return `${count} outcome ${count === 1 ? "criterion" : "criteria"}`;
}

/* ————————————————————————————————————————————————————————
   Metadata atoms
   ———————————————————————————————————————————————————————— */

export function MetaItem({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-[length:var(--t-11)] font-medium tabular-nums tracking-wide text-muted-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

export function MicroLabel({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <p
      className={cn(
        "text-[length:var(--t-11)] font-medium text-muted-foreground",
        className,
      )}
    >
      {children}
    </p>
  );
}
