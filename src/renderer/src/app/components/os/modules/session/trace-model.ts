import type { StepRecord, Task, TokenUsage } from "@shared/types";
import { activityPhaseLabels, resolveActivity } from "@/components/chat/activity";
import { toolCallInput } from "@/lib/tool-call-facts";
import type { LiveToolCall, LiveTurn } from "./use-live-session";

/* ============================================================================
   SESSION MODULE - TRACE MODEL
   ----------------------------------------------------------------------------
   The honest arithmetic behind the turn trace, kept pure so it is testable
   without a DOM. Every number here comes from the real record:
     - durations      turn.durationMs, tool call durationMs, thinkingMs
     - step offsets   StepRecord.startedAt/endedAt against the turn's start
     - tokens         the turn's own usage (a 0-filled side reads as absent)
     - cached input   only when a source actually reports it
     - LLM calls      only when a source actually reports them
     - run usage      task.usage, kept apart from the turn's own numbers
   Nothing is 0-filled or invented: a value the record does not carry stays
   null and the UI says "not reported" (or omits the row entirely). The
   client-composed plan card is not a tool execution, so it is not a step.
   ========================================================================= */

export type TraceStepKind = "model" | "tool" | "waiting" | "handoff" | "failed";

export interface TraceStep {
  id: string;
  kind: TraceStepKind;
  /** the real activity word: the note verbatim, or the registry phase label */
  label: string;
  /** the longer context a truncated label keeps in its title */
  detail?: string;
  /** real measured duration; null when the record has none */
  durationMs: number | null;
  /** real offsets from the turn start; null without backend timestamps */
  startOffsetMs: number | null;
  endOffsetMs: number | null;
}

export interface TraceTokenTotals {
  input: number | null;
  output: number | null;
  /** the sum of whatever sides were reported - never a 0-filled side */
  total: number | null;
}

export interface TraceStats {
  durationMs: number | null;
  /** the span timestamped steps really cover (a lower bound on the turn) */
  observedMs: number | null;
  tokens: TraceTokenTotals | null;
  cachedInputTokens: number | null;
  llmCalls: number | null;
  toolCalls: number;
  errors: number;
}

export interface TraceModel {
  steps: TraceStep[];
  stats: TraceStats;
  /** the unique longest step; ties stay unbadged rather than picked at random */
  slowestStepId: string | null;
  /** the span step bars scale against; null when nothing is positioned */
  scaleMs: number | null;
  /** the task's cumulative usage, kept apart from this turn's numbers */
  runUsage: TokenUsage | null;
}

export interface TraceSources {
  /** the backend task snapshot: real step timestamps and usage */
  task?: Task;
  /** cached input tokens, only when a backend surface reports them */
  cachedInputTokens?: number;
  /** model calls, only when a backend surface reports them */
  llmCalls?: number;
}

/** The plan card the live session composes onto a turn is not a tool run. */
const PLAN_CALL_PREFIX = "plan:";

/** A positive, finite number or null - zero and garbage read as unreported. */
function positive(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

/** A non-negative, finite number or null - offset zero is a real offset. */
function nonNegative(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

/** The turn's start in epoch ms, when its stamp parses. */
export function turnStartMs(turn: Pick<LiveTurn, "startedAt">): number | null {
  const ms = Date.parse(turn.startedAt);
  return Number.isFinite(ms) ? ms : null;
}

/** Compact trace durations: "400ms" / "1.2s" / "17s" / "1m 05s". */
export function formatTraceDuration(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 1000) return `${Math.round(safe)}ms`;
  if (safe < 60_000) {
    const seconds = safe / 1000;
    const text = seconds >= 10 ? String(Math.round(seconds)) : seconds.toFixed(1);
    return `${text.replace(/\.0$/, "")}s`;
  }
  const minutes = Math.floor(safe / 60_000);
  const seconds = Math.round((safe % 60_000) / 1000);
  return seconds > 0 ? `${minutes}m ${String(seconds).padStart(2, "0")}s` : `${minutes}m`;
}

/** The turn's own token usage, with unreported sides left null. */
export function tokenTotals(
  tokens: { input: number; output: number } | undefined,
): TraceTokenTotals | null {
  if (!tokens) return null;
  const input = positive(tokens.input);
  const output = positive(tokens.output);
  if (input === null && output === null) return null;
  return { input, output, total: (input ?? 0) + (output ?? 0) };
}

/** A task's usage only when the record really carries numbers. */
function runUsageOf(task: Task | undefined): TokenUsage | null {
  const usage = task?.usage;
  if (!usage) return null;
  if (!(usage.input > 0 || usage.output > 0 || usage.total > 0)) return null;
  return usage;
}

/** The newest step record that answers this tool call, if any. */
function stepRecordFor(
  call: LiveToolCall,
  steps: readonly StepRecord[],
): StepRecord | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]!;
    if (step.callId === call.id || step.id === call.id) return step;
  }
  return undefined;
}

/** Real span of one step record, from its own stamps. */
function recordDurationMs(record: StepRecord | undefined): number | null {
  if (!record?.startedAt || !record.endedAt) return null;
  const start = Date.parse(record.startedAt);
  const end = Date.parse(record.endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return end - start;
}

/** Offsets relative to the turn start - only when the stamps really exist. */
function stepOffsets(
  record: StepRecord | undefined,
  turnStart: number | null,
): { start: number | null; end: number | null } {
  if (!record || turnStart === null) return { start: null, end: null };
  const startedAt = Date.parse(record.startedAt);
  if (!Number.isFinite(startedAt)) return { start: null, end: null };
  /* a step stamped before the turn began is clock skew, not an offset */
  const start = nonNegative(startedAt - turnStart);
  if (start === null) return { start: null, end: null };
  const endedAt = record.endedAt ? Date.parse(record.endedAt) : NaN;
  const end =
    Number.isFinite(endedAt) && endedAt >= startedAt
      ? nonNegative(endedAt - turnStart)
      : null;
  return { start, end };
}

/** One line per real step, in the order the turn recorded them. */
export function traceStepsFor(turn: LiveTurn, task?: Task): TraceStep[] {
  const steps: TraceStep[] = [];
  const records = task?.steps ?? [];
  const turnStart = turnStartMs(turn);

  for (const [index, raw] of (turn.notes ?? []).entries()) {
    const note = raw.trim();
    if (!note) continue;
    steps.push({
      id: `note-${index}`,
      kind: "model",
      label: note,
      detail: note,
      durationMs: null,
      startOffsetMs: null,
      endOffsetMs: null,
    });
  }

  if (turn.thinking) {
    steps.push({
      id: "thinking",
      kind: "model",
      label: "Thought",
      detail: "Reasoning streamed by the model",
      durationMs: positive(turn.thinkingMs),
      startOffsetMs: null,
      endOffsetMs: null,
    });
  }

  for (const call of turn.toolCalls ?? []) {
    if (call.id.startsWith(PLAN_CALL_PREFIX)) continue;
    const record = stepRecordFor(call, records);
    const offsets = stepOffsets(record, turnStart);
    const durationMs = positive(call.durationMs) ?? recordDurationMs(record);
    const endOffsetMs =
      offsets.end ??
      (offsets.start !== null && durationMs !== null
        ? offsets.start + durationMs
        : null);
    const phase = activityPhaseLabels(call.tool);
    const activity = resolveActivity(call.tool);
    const failed = call.status === "error";
    const label = failed
      ? `${phase.past} · failed`
      : call.status === "running"
        ? `${phase.live}…`
        : phase.past;
    steps.push({
      id: `tool-${call.id}`,
      kind: failed
        ? "failed"
        : activity === "question"
          ? "waiting"
          : activity === "sub-agents"
            ? "handoff"
            : "tool",
      label,
      detail: toolCallInput(call.input) || call.title || call.tool,
      durationMs,
      startOffsetMs: offsets.start,
      endOffsetMs,
    });
  }

  if (turn.error) {
    steps.push({
      id: "turn-error",
      kind: "failed",
      label: "The turn failed",
      detail: turn.error,
      durationMs: null,
      startOffsetMs: null,
      endOffsetMs: null,
    });
  }

  return steps;
}

/** The unique longest step by real duration; a tie earns no badge. */
function slowestStepIdOf(steps: readonly TraceStep[]): string | null {
  let max = 0;
  let id: string | null = null;
  let tied = false;
  for (const step of steps) {
    if (step.durationMs === null) continue;
    if (step.durationMs > max) {
      max = step.durationMs;
      id = step.id;
      tied = false;
    } else if (step.durationMs === max && max > 0) {
      tied = true;
    }
  }
  return tied ? null : id;
}

/** Everything the trace panel renders, derived once from real inputs. */
export function buildTrace(turn: LiveTurn, sources: TraceSources = {}): TraceModel {
  const steps = traceStepsFor(turn, sources.task);
  const durationMs = positive(turn.durationMs);
  let observedMs: number | null = null;
  for (const step of steps) {
    if (step.endOffsetMs === null) continue;
    observedMs = Math.max(observedMs ?? 0, step.endOffsetMs);
  }
  const scaleMs = Math.max(durationMs ?? 0, observedMs ?? 0) || null;
  return {
    steps,
    stats: {
      durationMs,
      observedMs: observedMs !== null && observedMs > 0 ? observedMs : null,
      tokens: tokenTotals(turn.tokens),
      cachedInputTokens: positive(sources.cachedInputTokens),
      llmCalls: positive(sources.llmCalls),
      toolCalls: (turn.toolCalls ?? []).filter(
        (call) => !call.id.startsWith(PLAN_CALL_PREFIX),
      ).length,
      errors: steps.filter((step) => step.kind === "failed").length,
    },
    slowestStepId: slowestStepIdOf(steps),
    scaleMs,
    runUsage: runUsageOf(sources.task),
  };
}

/** The collapsed line: "3 steps · 17s". */
export function traceSummaryLine(model: TraceModel): string {
  const count = model.steps.length;
  const parts = [`${count} ${count === 1 ? "step" : "steps"}`];
  if (model.stats.durationMs !== null) {
    parts.push(formatTraceDuration(model.stats.durationMs));
  }
  return parts.join(" · ");
}

export interface TraceBarGeometry {
  leftPct: number;
  widthPct: number;
}

/** Where a step's bar sits on the shared scale - null when it has no offset. */
export function barGeometry(
  step: TraceStep,
  scaleMs: number | null,
): TraceBarGeometry | null {
  if (scaleMs === null || scaleMs <= 0 || step.startOffsetMs === null) return null;
  const end = step.endOffsetMs ?? step.startOffsetMs;
  const left = Math.min(100, Math.max(0, (step.startOffsetMs / scaleMs) * 100));
  const width = Math.min(
    100 - left,
    Math.max(0, ((end - step.startOffsetMs) / scaleMs) * 100),
  );
  return { leftPct: left, widthPct: width };
}
