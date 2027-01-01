"use client";

/* ============================================================================
   REVIEW — Checks row
   ----------------------------------------------------------------------------
   The branch's check suite as a row of chips: one chip per check, tinted by
   outcome — pass is success, fail is destructive, running spins in the one
   accent. Each chip carries its detail ("22 passed", "1 failed: auth.spec…")
   in a tooltip.
   ========================================================================= */

import { Check, ListChecks, X } from '@/components/ui/icons';
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { OsChangeRequest } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";

/* ————————————————————————————————————————————————————————
   Check chip vocabulary
   ———————————————————————————————————————————————————————— */

type CheckState = "pass" | "fail" | "running";

const CHECK_TONE: Record<CheckState, string> = {
  pass: "border-success/25 bg-success/10 text-success",
  fail: "border-destructive/25 bg-destructive/10 text-destructive",
  running: "border-ring/25 bg-ring/10 text-ring",
};

const CHECK_VERB: Record<CheckState, string> = {
  pass: "passed",
  fail: "failed",
  running: "running",
};

function CheckIcon({ status }: { status: CheckState }) {
  if (status === "pass") {
    return <Check className="size-3" strokeWidth={2.4} aria-hidden />;
  }
  if (status === "fail") {
    return <X className="size-3" strokeWidth={2.4} aria-hidden />;
  }
  return (
    <span aria-hidden className="shine-text text-[length:var(--t-11)] leading-none">
      ···
    </span>
  );
}

/* ————————————————————————————————————————————————————————
   The row
   ———————————————————————————————————————————————————————— */

export function ChecksRow({ checks }: { checks: OsChangeRequest["checks"] }) {
  if (!checks || checks.length === 0) {
    return (
      <p className="flex items-center gap-1.5 text-[length:var(--t-13)] text-muted-foreground">
        <ListChecks className="size-3.5" strokeWidth={1.7} aria-hidden />
        The review backend reports no checks for this change request.
      </p>
    );
  }

  const passing = checks.filter((c) => c.status === "pass").length;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {checks.map((check) => (
        <Tooltip key={check.name}>
          <TooltipTrigger asChild>
            <span
              className={cn(
                "inline-flex cursor-default items-center gap-1.5 rounded-[var(--shape-control)] border px-2 py-0.5 font-mono text-[length:var(--t-11)] font-medium",
                CHECK_TONE[check.status],
              )}
            >
              <CheckIcon status={check.status} />
              {check.name}
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-64">
            <p className="font-mono text-[length:var(--t-11)]">{check.name}</p>
            <p className="text-[length:var(--t-12)] text-muted-foreground">
              {CHECK_VERB[check.status]} — {check.detail}
            </p>
          </TooltipContent>
        </Tooltip>
      ))}
      <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
        {passing}/{checks.length} green
      </span>
    </div>
  );
}
