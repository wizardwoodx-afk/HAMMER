"use client";

/* ============================================================================
   GOALS — Goal row
   ----------------------------------------------------------------------------
   One goal, one card: title + status pill, the definition of done (or the
   criteria count when none is written), a compact criteria preview, the
   parent goal when it resolves in the list, and created/updated times.
   Clicking the row expands the full definition + criteria inline below it.

   Interaction law: the ROW is one real <button> — an inset hit-area beneath
   the content layer, so keyboard tab order reads naturally and the row stays
   a single tab stop. The expanded detail is part of the same card.
   ========================================================================= */

import { memo } from "react";
import { ChevronDown, CornerDownLeft } from "@/components/ui/icons";
import type { GoalRecordView } from "@shared/types";
import { timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { GoalDetail } from "./goal-detail";
import {
  CRITERION_KIND_LABELS,
  GoalStatusPill,
  MicroLabel,
  criteriaCountLabel,
  goalStatusLabel,
} from "./shared";

const COMPACT_CRITERIA_LIMIT = 3;

function GoalRowImpl({
  goal,
  parentTitle,
  expanded,
  onToggle,
}: {
  goal: GoalRecordView;
  /** Parent goal's title, only when parentGoalId resolves in the loaded list. */
  parentTitle?: string;
  expanded: boolean;
  onToggle: (id: string) => void;
}) {
  const criteria = goal.outcomeCriteria ?? [];
  const compactCriteria = criteria.slice(0, COMPACT_CRITERIA_LIMIT);
  const detailId = `goal-detail-${goal.id}`;

  return (
    <article
      className={cn(
        "panel-surface group relative isolate rounded-xl transition-[border-color,background-color,box-shadow] duration-200 ease-out",
        "hover:border-foreground/20 focus-within:border-foreground/20",
      )}
    >
      {/* the row itself — one hit-area button under the content layer */}
      <button
        type="button"
        onClick={() => onToggle(goal.id)}
        aria-expanded={expanded}
        aria-controls={detailId}
        className="absolute inset-0 z-0 rounded-xl text-left focus-visible:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30"
      >
        <span className="sr-only">
          {expanded ? "Collapse" : "Expand"} goal: {goal.title} — {goalStatusLabel(goal.status)}
        </span>
      </button>

      <div className={cn("p-4", expanded && "pb-3")}>
        {/* ——— title + status + expand chevron ——— */}
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 flex-1 truncate text-[length:var(--t-13)] font-medium tracking-tight text-foreground">
            {goal.title}
          </h3>
          <GoalStatusPill status={goal.status} className="shrink-0" />
          <ChevronDown
            className={cn(
              "mt-0.5 size-3.5 shrink-0 text-muted-foreground/80 transition-transform duration-200 ease-out",
              expanded && "rotate-180",
            )}
            strokeWidth={1.7}
            aria-hidden
          />
        </div>

        {/* ——— parent goal, when it resolves in the list ——— */}
        {parentTitle && (
          <p className="mt-1.5 inline-flex max-w-full items-center gap-1 text-[length:var(--t-11)] text-muted-foreground">
            <CornerDownLeft className="size-3 shrink-0" strokeWidth={1.7} aria-hidden />
            <span className="truncate">
              under <span className="font-medium text-foreground/80">{parentTitle}</span>
            </span>
          </p>
        )}

        {/* ——— definition of done excerpt, or the criteria count ——— */}
        <div className="mt-2.5 min-w-0">
          {goal.definitionOfDone ? (
            <>
              <MicroLabel>Definition of done</MicroLabel>
              <p className="mt-0.5 line-clamp-2 text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
                {goal.definitionOfDone}
              </p>
            </>
          ) : criteria.length > 0 ? (
            <p className="text-[length:var(--t-13)] text-muted-foreground">
              {criteriaCountLabel(criteria.length)} — no definition of done written
            </p>
          ) : (
            <p className="text-[length:var(--t-13)] text-muted-foreground">
              No definition of done yet
            </p>
          )}
        </div>

        {/* ——— criteria preview, compact ——— */}
        {compactCriteria.length > 0 && (
          <ul className="mt-2.5 space-y-1" aria-label="Outcome criteria preview">
            {compactCriteria.map((criterion) => (
              <li key={criterion.id} className="flex min-w-0 items-baseline gap-2">
                <span className="shrink-0 rounded-[var(--shape-control)] border border-border bg-secondary/50 px-1.5 py-px text-[length:var(--t-11)] font-medium text-muted-foreground">
                  {CRITERION_KIND_LABELS[criterion.kind]}
                </span>
                <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] text-muted-foreground">
                  {criterion.description}
                </span>
              </li>
            ))}
            {criteria.length > COMPACT_CRITERIA_LIMIT && (
              <li className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                +{criteria.length - COMPACT_CRITERIA_LIMIT} more — expand to see all
              </li>
            )}
          </ul>
        )}

        {/* ——— created / updated / continuations ——— */}
        <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-border pt-2.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          <span>
            Created <span className="text-foreground/70">{timeAgo(goal.createdAt)}</span>
          </span>
          <span aria-hidden className="text-border">·</span>
          <span>
            Updated <span className="text-foreground/70">{timeAgo(goal.updatedAt)}</span>
          </span>
          {goal.maxContinuations !== undefined && (
            <>
              <span aria-hidden className="text-border">·</span>
              <span>
                up to{" "}
                <span className="text-foreground/70">
                  {goal.maxContinuations}{" "}
                  {goal.maxContinuations === 1 ? "continuation" : "continuations"}
                </span>
              </span>
            </>
          )}
          {goal.definitionOfDone && criteria.length > 0 && (
            <>
              <span aria-hidden className="text-border">·</span>
              <span>{criteriaCountLabel(criteria.length)}</span>
            </>
          )}
        </div>
      </div>

      {/* ——— expanded detail, inline ——— */}
      {expanded && (
        <div id={detailId} className="border-t border-border px-4 pb-4 pt-3.5">
          <GoalDetail goal={goal} parentTitle={parentTitle} />
        </div>
      )}
    </article>
  );
}

export const GoalRow = memo(GoalRowImpl);
