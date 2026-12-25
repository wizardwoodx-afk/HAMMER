"use client";

/* ============================================================================
   GOALS — Goal detail (inline expansion)
   ----------------------------------------------------------------------------
   The expanded half of one goal row: the full definition of done, every
   outcome criterion with its kind, target and expected output, and the
   record's own meta (status, parent, continuations, created/updated).
   Renders only what the GoalGraph record actually carries — no owners,
   progress, or check-ins are invented here.
   ========================================================================= */

import { CircleCheck } from "@/components/ui/icons";
import type { GoalRecordView } from "@shared/types";
import { KeyValue, formatDate, timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import {
  CRITERION_KIND_LABELS,
  GoalStatusPill,
  MicroLabel,
  criteriaCountLabel,
} from "./shared";

export function GoalDetail({
  goal,
  parentTitle,
}: {
  goal: GoalRecordView;
  parentTitle?: string;
}) {
  const criteria = goal.outcomeCriteria ?? [];

  const metaItems: Array<{ key: string; value: React.ReactNode }> = [
    { key: "Status", value: <GoalStatusPill status={goal.status} /> },
    {
      key: "Created",
      value: (
        <span className="tabular-nums">
          {formatDate(goal.createdAt)}{" "}
          <span className="text-muted-foreground">({timeAgo(goal.createdAt)})</span>
        </span>
      ),
    },
    {
      key: "Updated",
      value: (
        <span className="tabular-nums">
          {formatDate(goal.updatedAt)}{" "}
          <span className="text-muted-foreground">({timeAgo(goal.updatedAt)})</span>
        </span>
      ),
    },
    {
      key: "Criteria",
      value: <span className="tabular-nums">{criteria.length}</span>,
    },
    {
      key: "Max continuations",
      value:
        goal.maxContinuations !== undefined ? (
          <span className="tabular-nums">{goal.maxContinuations}</span>
        ) : (
          <span className="text-muted-foreground">no cap set</span>
        ),
    },
    ...(parentTitle
      ? [{ key: "Parent goal", value: <span className="truncate">{parentTitle}</span> }]
      : []),
  ];

  return (
    <div className="space-y-4">
      {/* ——— definition of done, in full ——— */}
      {goal.definitionOfDone ? (
        <div>
          <p className="flex items-center gap-1.5">
            <CircleCheck
              className={cn(
                "size-3.5",
                goal.status === "achieved" ? "text-success" : "text-muted-foreground/80",
              )}
              strokeWidth={1.8}
              aria-hidden
            />
            <MicroLabel>Definition of done</MicroLabel>
          </p>
          <p className="mt-1.5 whitespace-pre-wrap text-[length:var(--t-13)] leading-relaxed text-foreground/90">
            {goal.definitionOfDone}
          </p>
        </div>
      ) : null}

      {/* ——— every outcome criterion ——— */}
      {criteria.length > 0 ? (
        <div>
          <MicroLabel>
            Outcome criteria ·{" "}
            <span className="tabular-nums normal-case">{criteriaCountLabel(criteria.length)}</span>
          </MicroLabel>
          <ul className="mt-2 space-y-2" aria-label="Outcome criteria">
            {criteria.map((criterion) => (
              <li
                key={criterion.id}
                className="flex items-start gap-2.5 rounded-lg border border-border/70 bg-card/60 px-3 py-2.5"
              >
                <span className="mt-px shrink-0 rounded-[var(--shape-control)] border border-border bg-secondary/50 px-1.5 py-0.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
                  {CRITERION_KIND_LABELS[criterion.kind]}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[length:var(--t-13)] leading-relaxed text-foreground/90">
                    {criterion.description}
                  </span>
                  {criterion.target && (
                    <span className="mt-0.5 block truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                      {criterion.target}
                    </span>
                  )}
                  {criterion.expected && (
                    <span className="mt-0.5 block text-[length:var(--t-11)] text-muted-foreground">
                      Expected: <span className="font-mono">{criterion.expected}</span>
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {!goal.definitionOfDone && criteria.length === 0 ? (
        <p className="text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
          No definition of done or outcome criteria on this goal yet.
        </p>
      ) : null}

      {/* ——— the record's own meta ——— */}
      <KeyValue columns={2} items={metaItems} />
    </div>
  );
}
