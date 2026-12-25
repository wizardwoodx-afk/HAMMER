"use client";

import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import {
  ChevronDown,
  CircleAlert,
  Handshake,
  Hourglass,
  Pause,
  Play,
  Sparkles,
  Wrench,
} from "@/components/ui/icons";
import { formatTokens } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import type { Task } from "@shared/types";
import {
  barGeometry,
  buildTrace,
  formatTraceDuration,
  traceSummaryLine,
  type TraceModel,
  type TraceStep,
  type TraceStepKind,
} from "./trace-model";
import type { LiveTurn } from "./use-live-session";

/* ============================================================================
   SESSION MODULE - TURN TRACE
   ----------------------------------------------------------------------------
   The proof-of-work line under a finished agent turn: "3 steps · 17s  Trace".
   Collapsed by default; opening it reveals our own inline panel (never a
   modal over the app):
     header    the summary stats from real data only - duration, tokens,
               cached input (only when reported), LLM calls, tool calls,
               errors - with "not reported" where the record is silent
     timeline  one row per real step (icon, label, positioned duration bar,
               duration, the "Slowest" badge on the unique max)
     legend    Model call / Tool call / Waiting / Handoff / Failed
     playback  optional step-through highlighting, pure local state
   Step offsets come from the backend task's own StepRecord stamps against
   the turn start; when the task is not readable the bars are omitted rather
   than guessed. The task's usage rides as a clearly-labelled task total, never
   folded into the turn's own numbers.
   ========================================================================= */

const KIND_META: Record<
  TraceStepKind,
  { label: string; Icon: typeof Wrench; tone: string; bar: string; dot: string }
> = {
  model: {
    label: "Model call",
    Icon: Sparkles,
    tone: "text-ring",
    bar: "bg-ring/60",
    dot: "bg-ring",
  },
  tool: {
    label: "Tool call",
    Icon: Wrench,
    tone: "text-foreground/60",
    bar: "bg-foreground/30",
    dot: "bg-foreground/40",
  },
  waiting: {
    label: "Waiting",
    Icon: Hourglass,
    tone: "text-warning",
    bar: "bg-warning/60",
    dot: "bg-warning",
  },
  handoff: {
    label: "Handoff",
    Icon: Handshake,
    tone: "text-info",
    bar: "bg-info/60",
    dot: "bg-info",
  },
  failed: {
    label: "Failed",
    Icon: CircleAlert,
    tone: "text-destructive",
    bar: "bg-destructive/60",
    dot: "bg-destructive",
  },
};

const LEGEND: TraceStepKind[] = ["model", "tool", "waiting", "handoff", "failed"];

/* ——— the task read: only when the trace opens, fail-soft (a missing bridge
       or a task that moved on simply leaves offsets and totals out) ——— */

function useTraceTask(taskId: string | undefined, enabled: boolean): Task | undefined {
  const [task, setTask] = useState<Task | undefined>(undefined);
  useEffect(() => {
    if (!enabled || !taskId) return;
    let cancelled = false;
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    const pending = api?.getTask?.(taskId);
    if (!pending) return;
    void pending.then(
      (next) => {
        if (!cancelled && next) setTask(next);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [taskId, enabled]);
  return task;
}

/* ——— playback: highlights one row at a time, transform/opacity-free (the
       row's background only), reduced motion safe because nothing moves ——— */

const STEP_MS = 900;
const SPEEDS = [1, 2, 4] as const;
type Speed = (typeof SPEEDS)[number];

interface Playback {
  playing: boolean;
  active: number | null;
  speed: Speed;
  toggle: () => void;
  stop: () => void;
  cycleSpeed: () => void;
}

function usePlayback(count: number): Playback {
  const [playing, setPlaying] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const [speed, setSpeed] = useState<Speed>(1);

  useEffect(() => {
    if (!playing || count === 0) return;
    if (active !== null && active >= count - 1) {
      setPlaying(false);
      return;
    }
    const id = window.setInterval(() => {
      setActive((current) => Math.min((current ?? -1) + 1, count - 1));
    }, STEP_MS / speed);
    return () => window.clearInterval(id);
  }, [playing, active, count, speed]);

  const toggle = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    setActive((current) =>
      current === null || current >= count - 1 ? 0 : current,
    );
    setPlaying(true);
  };
  const stop = () => setPlaying(false);
  const cycleSpeed = () =>
    setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length]!);

  return { playing, active, speed, toggle, stop, cycleSpeed };
}

/* ——— one stat cell of the summary grid ——— */

function Stat({
  label,
  value,
  title,
}: {
  label: string;
  value: string;
  title?: string;
}) {
  return (
    <div className="min-w-[5.5rem]">
      <dt className="text-[length:var(--t-11)] leading-4 text-muted-foreground">
        {label}
      </dt>
      <dd
        className="truncate font-mono text-[length:var(--t-12)] tabular-nums text-foreground/85"
        title={title ?? value}
      >
        {value}
      </dd>
    </div>
  );
}

/* ——— one step row: icon, label, positioned bar, duration, slowest badge ——— */

function StepRow({
  step,
  model,
  active,
}: {
  step: TraceStep;
  model: TraceModel;
  active: boolean;
}) {
  const meta = KIND_META[step.kind];
  const bar = barGeometry(step, model.scaleMs);
  const slowest = model.slowestStepId === step.id;
  return (
    <li
      aria-current={active ? "step" : undefined}
      data-kind={step.kind}
      className={cn(
        "flex items-center gap-2 rounded-md px-1.5 py-1 transition-colors duration-150 ease-out motion-reduce:transition-none",
        active ? "bg-accent/45" : "hover:bg-accent/20",
      )}
    >
      <meta.Icon
        className={cn("size-3 shrink-0", meta.tone)}
        strokeWidth={1.8}
        aria-hidden
      />
      <span
        className="min-w-0 flex-1 truncate text-[length:var(--t-12)] text-foreground/85"
        title={step.detail ?? step.label}
      >
        {step.label}
      </span>
      {slowest && (
        <span className="shrink-0 rounded-[var(--shape-chip)] border border-border/70 px-1.5 text-[length:var(--t-11)] leading-4 text-muted-foreground">
          Slowest
        </span>
      )}
      <span
        aria-hidden
        data-trace-bar
        title={bar ? undefined : "No start/end timestamps reported for this step"}
        className="relative h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-secondary/70"
      >
        {bar && (
          <span
            className={cn("absolute inset-y-0 rounded-full", meta.bar)}
            style={{
              left: `${bar.leftPct}%`,
              width: `${bar.widthPct}%`,
              minWidth: 2,
            }}
          />
        )}
      </span>
      <span className="w-12 shrink-0 text-right font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
        {step.durationMs !== null ? formatTraceDuration(step.durationMs) : ""}
      </span>
    </li>
  );
}

/* ——— the expanded viewer ——— */

function TraceViewer({ model, playback }: { model: TraceModel; playback: Playback }) {
  const { durationMs, observedMs, tokens, cachedInputTokens, llmCalls, toolCalls, errors } =
    model.stats;

  const durationLabel =
    durationMs !== null
      ? formatTraceDuration(durationMs)
      : observedMs !== null
        ? `≥ ${formatTraceDuration(observedMs)}`
        : "not reported";
  const durationTitle =
    durationMs !== null
      ? "The turn's own recorded duration"
      : observedMs !== null
        ? "The span timestamped steps cover - the turn's own duration was not reported"
        : "The turn reported no duration";

  const tokenLabel =
    tokens === null || tokens.total === null
      ? "not reported"
      : `${formatTokens(tokens.total)} tok`;
  const tokenTitle =
    tokens === null
      ? "The turn reported no token usage"
      : [
          tokens.input !== null ? `input ${tokens.input.toLocaleString()}` : null,
          tokens.output !== null ? `output ${tokens.output.toLocaleString()}` : null,
        ]
          .filter(Boolean)
          .join(" · ");

  const runTotal = (() => {
    const usage = model.runUsage;
    if (!usage) return null;
    const parts: string[] = [];
    if (usage.input > 0) parts.push(`${formatTokens(usage.input)} in`);
    if (usage.output > 0) parts.push(`${formatTokens(usage.output)} out`);
    if (parts.length === 0 && usage.total > 0) parts.push(`${formatTokens(usage.total)} tok`);
    return parts.length > 0 ? parts.join(" / ") : null;
  })();

  return (
    <>
      <dl className="flex flex-wrap gap-x-5 gap-y-2">
        <Stat label="Duration" value={durationLabel} title={durationTitle} />
        <Stat label="Tokens" value={tokenLabel} title={tokenTitle} />
        {cachedInputTokens !== null && (
          <Stat
            label="Cached input"
            value={`${formatTokens(cachedInputTokens)} tok`}
            title="Reported by the backend as cached input"
          />
        )}
        <Stat
          label="LLM calls"
          value={llmCalls !== null ? String(llmCalls) : "not reported"}
          title={
            llmCalls !== null
              ? "Model calls reported by the backend"
              : "The backend reports no model call count for this turn"
          }
        />
        <Stat label="Tool calls" value={String(toolCalls)} />
        <Stat
          label="Errors"
          value={String(errors)}
          title="Failed steps recorded in this turn"
        />
      </dl>
      {runTotal && (
        <p className="mt-1.5 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          Task total · {runTotal}
        </p>
      )}

      <div className="mt-2.5 flex items-center gap-1.5">
        <p className="text-[length:var(--t-11)] font-medium text-foreground/70">
          Steps
        </p>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={playback.toggle}
            aria-label={playback.playing ? "Pause step playback" : "Play step playback"}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 ease-out hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none"
          >
            {playback.playing ? (
              <Pause className="size-3" strokeWidth={1.8} aria-hidden />
            ) : (
              <Play className="size-3" strokeWidth={1.8} aria-hidden />
            )}
          </button>
          <button
            type="button"
            onClick={playback.cycleSpeed}
            aria-label={`Playback speed ${playback.speed}x`}
            className="inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground transition-colors duration-150 ease-out hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none"
          >
            {playback.speed}x
          </button>
        </div>
      </div>

      <ol aria-label="Trace steps" className="mt-1 space-y-0.5">
        {model.steps.map((step, index) => (
          <StepRow
            key={step.id}
            step={step}
            model={model}
            active={playback.active === index}
          />
        ))}
      </ol>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/50 pt-2 text-[length:var(--t-11)] text-muted-foreground">
        {LEGEND.map((kind) => (
          <span key={kind} className="inline-flex items-center gap-1">
            <span
              className={cn("size-1.5 rounded-full", KIND_META[kind].dot)}
              aria-hidden
            />
            {KIND_META[kind].label}
          </span>
        ))}
      </div>
    </>
  );
}

/* ——— the turn's trace: collapsed line, then the inline viewer ——— */

export interface TracePanelProps {
  turn: LiveTurn;
  /** the backend task id: real step stamps and usage are read on open */
  taskId?: string;
  /** an already-loaded task snapshot (tests and future parents) */
  task?: Task;
  /** cached input tokens, when a backend surface reports them */
  cachedInputTokens?: number;
  /** model calls, when a backend surface reports them */
  llmCalls?: number;
  /** the turn's receipt, set on the same line as the trigger */
  receipt?: ReactNode;
}

export function TracePanel({
  turn,
  taskId,
  task,
  cachedInputTokens,
  llmCalls,
  receipt,
}: TracePanelProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const loadedTask = useTraceTask(taskId, open && task === undefined);
  const activeTask = task ?? loadedTask;
  const model = useMemo(
    () => buildTrace(turn, { task: activeTask, cachedInputTokens, llmCalls }),
    [turn, activeTask, cachedInputTokens, llmCalls],
  );
  const playback = usePlayback(model.steps.length);

  if (model.steps.length === 0) return receipt ?? null;

  const toggleOpen = () => {
    if (open) playback.stop();
    setOpen(!open);
  };

  return (
    <div className="flex flex-col items-start">
      <div className="flex flex-wrap items-center gap-x-2.5">
      <button
        type="button"
        onClick={toggleOpen}
        aria-label={`${traceSummaryLine(model)} Trace`}
        title={traceSummaryLine(model)}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className="-ml-1.5 inline-flex h-7 items-center gap-1.5 rounded-lg px-1.5 text-[length:var(--t-11)] text-muted-foreground transition-colors duration-150 ease-out hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none"
      >
        <ChevronDown
          className={cn(
            "size-3 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none",
            open && "rotate-180",
          )}
          strokeWidth={1.8}
          aria-hidden
        />
        <span>Trace</span>
      </button>
      {receipt}
      </div>
      {open && (
        <section
          id={panelId}
          aria-label={`Turn trace: ${traceSummaryLine(model)}`}
          className="mt-1.5 w-full rounded-xl border border-border/60 bg-foreground/[0.02] px-2.5 py-2"
        >
          <TraceViewer model={model} playback={playback} />
        </section>
      )}
    </div>
  );
}
