"use client";

import { useEffect, useMemo, useRef } from "react";
import { motion } from "framer-motion";
import { Check } from '@/components/ui/icons';
import { recordMilestone } from "@/components/os/emotion";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import { cn } from "@/lib/utils";
import type { LiveToolCall, LiveTurn } from "./use-live-session";

/* ============================================================================
   SESSION MODULE — the working plan card (todo/progress)
   ----------------------------------------------------------------------------
   Task-shaped briefs open with a plan: this card turns the agent's todo.write
   into a live checklist. The steps advance with the turn itself — each tool
   that lands after the plan checks a step off, the working bar fills, and the
   active step carries the house pulse. A run that finished closes the list; a
   run that was stopped keeps the steps it reached. The plan is a receipt of
   what happened, not a promise of what might.
   ========================================================================= */

/* ——— parsing (plan: title / step N: text) ——— */

interface ParsedPlan {
  title: string;
  steps: string[];
}

function parsePlan(output: string): ParsedPlan | null {
  const lines = output.split("\n");
  let title = "";
  const steps: string[] = [];
  for (const line of lines) {
    const t = /^plan:\s*(.+)$/.exec(line.trim());
    if (t) title = t[1]!.trim();
    const s = /^step\s+\d+:\s*(.+)$/.exec(line.trim());
    if (s) steps.push(s[1]!.trim());
  }
  if (steps.length === 0) return null;
  return { title: title || "Working plan", steps };
}

/* step states across the turn's life */
type StepState = "pending" | "active" | "done";

/** Where each step stands. While the turn runs, the work that landed after the
 *  plan moves it on; writing the plan again is not work. Only a run that truly
 *  finished closes the list: one that was stopped or failed keeps the steps it
 *  reached, and its last step is never ticked. */
export function planLadder(
  total: number,
  call: Pick<LiveToolCall, "id" | "planFinished">,
  turn: Pick<LiveTurn, "toolCalls" | "streaming" | "stopKind" | "error">,
): { states: StepState[]; done: number; streaming: boolean } {
  const streaming = !!turn.streaming;
  const finished =
    !streaming && !turn.stopKind && !turn.error && call.planFinished !== false;
  const tools = turn.toolCalls ?? [];
  const work = tools
    .slice(tools.findIndex((c) => c.id === call.id) + 1)
    .filter((c) => !/(^|[.:_])(update_plan|todo\.write)$/.test(c.tool));
  const landed = Math.min(
    work.filter((c) => c.status === "done").length,
    Math.max(0, total - 1),
  );
  const states = Array.from({ length: total }, (_, i): StepState => {
    if (finished || i < landed) return "done";
    return streaming && i === landed ? "active" : "pending";
  });
  return { states, done: states.filter((s) => s === "done").length, streaming };
}

export interface PlanCardProps {
  call: LiveToolCall;
  /** the owning turn — the steps advance against its other tool calls */
  turn: LiveTurn;
}

export function PlanCard({ call, turn }: PlanCardProps) {
  const parsed = useMemo(() => parsePlan(call.output), [call.output]);
  const reducedMotion = useAppReducedMotion();

  /* — the plan's last step landed: recorded once per plan.
     The ref keeps the record single even as the ladder re-renders — */
  const celebratedRef = useRef<string | null>(null);

  const ladder = useMemo(
    () => (parsed ? planLadder(parsed.steps.length, call, turn) : null),
    [parsed, call, turn],
  );

  /* ——— the plan's quiet applause: when every step the plan carried lands
      and the turn settles, the mark is kept. The card itself shows it is
      complete; a pill over the page would cover the answer ——— */
  useEffect(() => {
    if (!parsed || !ladder || ladder.streaming) return;
    const complete = parsed.steps.length > 0 && ladder.done === parsed.steps.length;
    const key = `${call.id}:${parsed.steps.length}`;
    if (!complete || celebratedRef.current === key) return;
    celebratedRef.current = key;
    recordMilestone(`plan-${call.id}`, "A plan completed, every step");
  }, [parsed, ladder, call.id]);

  if (!parsed || !ladder) return null;

  const total = parsed.steps.length;

  return (
    <motion.section
      initial={reducedMotion ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={
        reducedMotion ? { duration: 0 } : { duration: 0.26, ease: [0.22, 0.8, 0.2, 1] }
      }
      aria-label="Working plan"
      className="relative overflow-hidden rounded-2xl border border-border/70 bg-secondary/20"
    >
      {/* the mirror edge */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-3 top-0 h-px bg-gradient-to-r from-transparent via-foreground/12 to-transparent"
      />

      {/* header — the plan's title + the honest counter */}
      <div className="flex items-baseline gap-2 px-3.5 pb-2.5 pt-3">
        <p className="min-w-0 flex-1 truncate text-[length:var(--t-13)] font-medium text-foreground/90">
          {parsed.title}
        </p>
        <span
          className={cn(
            "shrink-0 font-mono text-[length:var(--t-11)] tabular-nums",
            ladder.done === total
              ? "text-success/80"
              : "text-muted-foreground",
          )}
        >
          {ladder.done}/{total}
        </span>
      </div>

      {/* the progress bar — fills as the turn's tools land; a slow sweep
          rides it while the turn is still live */}
      <div
        className="mx-3.5 mb-2 h-[3px] overflow-hidden rounded-full bg-secondary/70"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={ladder.done}
        aria-label={`${ladder.done} of ${total} steps done`}
      >
        <div className="relative h-full w-full">
          <motion.div
            initial={reducedMotion ? false : { scaleX: 0 }}
            animate={{ scaleX: ladder.done / total }}
            transition={
              reducedMotion ? { duration: 0 } : { duration: 0.45, ease: [0.22, 0.8, 0.2, 1] }
            }
            className={cn(
              "h-full w-full origin-left rounded-full",
              ladder.done === total ? "bg-success/60" : "bg-ring/70",
            )}
          />
          {ladder.streaming && ladder.done < total && (
            <span className="plan-track-sweep absolute inset-0" aria-hidden />
          )}
        </div>
      </div>

      {/* the steps */}
      <ol className="space-y-px px-3 pb-3">
        {parsed.steps.map((step, i) => {
          const state = ladder.states[i] ?? "pending";
          return (
            <motion.li
              key={step}
              initial={reducedMotion ? false : { opacity: 0, x: -3 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{
                delay: reducedMotion ? 0 : i * 0.05,
                duration: reducedMotion ? 0 : 0.2,
                ease: [0.22, 0.8, 0.2, 1],
              }}
              className="flex items-center gap-2.5 rounded-lg px-1.5 py-1.5 transition-colors duration-200 hover:bg-accent/25"
            >
              <span
                aria-hidden
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded-full border transition-[background-color,border-color] duration-200 ease-out",
                  state === "done"
                    ? "border-success/40 bg-success/15"
                    : state === "active"
                      ? "border-ring/50"
                      : "border-border/80",
                )}
              >
                {state === "done" ? (
                  <Check
                    className="size-2.5 text-success"
                    strokeWidth={2.6}
                    aria-hidden
                  />
                ) : state === "active" ? (
                  <span className="size-1.5 rounded-full bg-ring orbit-pulse" />
                ) : (
                  <span className="size-1 rounded-full bg-muted-foreground/30" />
                )}
              </span>
              <span
                className={cn(
                  "min-w-0 flex-1 text-[length:var(--t-12)] leading-snug transition-colors duration-200",
                  state === "done"
                    ? "text-muted-foreground"
                    : state === "active"
                      ? "font-medium text-foreground"
                      : "text-muted-foreground",
                )}
              >
                {step}
              </span>
              {state === "active" && (
                <span className="shrink-0 pr-0.5 font-mono text-[length:var(--t-11)] text-ring/80">
                  now
                </span>
              )}
            </motion.li>
          );
        })}
      </ol>
    </motion.section>
  );
}
