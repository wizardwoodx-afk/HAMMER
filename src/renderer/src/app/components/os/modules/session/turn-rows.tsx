"use client";

import { useWaitingStore } from "@/lib/stores/waiting-store";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { ChevronRight, FileText } from '@/components/ui/icons';
import {
  ACTIVITY_META,
  activityPhaseLabels,
  resolveActivity,
  type ActivityKind,
} from "@/components/chat/activity";
import { MarkdownRenderer } from "@/components/markdown";
import { IncrementalMarkdown } from "@/components/markdown/markdown-renderer";
import { SiMessage } from "@/components/selfimpulse-ui-adapter";
import { formatBytes, formatDuration, formatTime } from "@/components/os/primitives";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { isLaunched, landMessage } from "@/lib/motion/send-flight";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import { DURATION } from "@renderer/motion/timing";
import { cn } from "@/lib/utils";
import { AgentFace } from "./agent-face";
import { PlanCard } from "./plan-card";
import { QuestionCard } from "./question-card";
import { SubAgentsCard } from "./sub-agents-card";
import { ThinkingBlock } from "./thinking-block";
import { ToolCallCard } from "./tool-call-card";
import { TracePanel } from "./trace-panel";
import { TurnErrorNotice } from "./turn-error-notice";
import { TurnProvenance } from "./turn-provenance";
import { CheckedNote } from "./checked-note";
import { AgentTurnActions, UserTurnActions } from "./turn-actions";
import { MessageActionsMenu } from "./message-actions";
import { LedgerRow, RunLedger, useElapsedSeconds } from "./run-ledger";
import { aggregateEdits, BackgroundTaskRows, EditedFilesCard } from "./turn-outputs";
import type { LiveToolCall, LiveTurn } from "./use-live-session";
import { humanizeProviderErrorText } from "@shared/errorText";

/* ============================================================================
   MOTION IN THE THREAD
   ----------------------------------------------------------------------------
   Two motions, both opacity + transform only, both on the house tokens
   (@renderer/motion/timing), both dropped under reduced motion:

   · a NEW turn rises 6px into place over 180ms (the "enter" token) - once,
     when it first appears. History never animates: rows already in the log
     when the thread mounted are the past, and replaying their entrance on
     every open is exactly the cascade this interface does not do.
   · a fold (the run trace, the multi-step tool list) fades its content in
     over 180ms and out over 130ms before unmounting. Height is a layout
     property: this repo has no grid-template-rows fold to reuse, so the
     content leaves the flow when the fade is over instead of the height
     being animated.
   ========================================================================= */

/** One new turn's entrance: fade + 6px rise on the house enter curve. */
export const TURN_ENTER_CLASS =
  "animate-in fade-in-0 slide-in-from-bottom-[6px] duration-[180ms] ease-[cubic-bezier(0.23,1,0.32,1)]";

export const FOLD_ENTER_CLASS =
  "animate-in fade-in-0 slide-in-from-top-[2px] duration-[180ms] ease-[cubic-bezier(0.23,1,0.32,1)]";

/* Exit is shorter than its entrance (the house direction law) and keeps its
   final frame until the unmount, so a faded-out fold never flashes back. */
export const FOLD_EXIT_CLASS =
  "animate-out fade-out-0 slide-out-to-top-[2px] duration-[130ms] ease-[cubic-bezier(0.4,0,1,1)] fill-mode-forwards";

/** The exit half's clock; the unmount waits for it. */
export const FOLD_EXIT_MS = DURATION.exit * 1000;

export function foldMotionClass(
  phase: "enter" | "exit" | null,
  reduced: boolean,
): string | undefined {
  if (!phase || reduced) return undefined;
  return phase === "enter" ? FOLD_ENTER_CLASS : FOLD_EXIT_CLASS;
}

/**
 * Mount-time motion for a disclosure: opening fades the content in, closing
 * keeps it mounted for the short exit before removing it. The first render
 * never animates - a fold that opens by default on a historical turn is
 * history, not an interaction - and reduced motion collapses both halves to
 * an instant show/hide.
 */
export function useFoldMotion(
  open: boolean,
  reduced: boolean,
): { mounted: boolean; className: string | undefined } {
  const [mounted, setMounted] = useState(open);
  const [phase, setPhase] = useState<"enter" | "exit" | null>(null);
  /* the toggle it last reacted to: effects re-run for `mounted` too, and only
     a real open/close change may start a motion */
  const wasOpen = useRef(open);

  useEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    if (open) {
      setMounted(true);
      setPhase("enter");
      return;
    }
    if (!mounted) return;
    if (reduced) {
      setMounted(false);
      setPhase(null);
      return;
    }
    setPhase("exit");
    const timer = window.setTimeout(() => {
      setMounted(false);
      setPhase(null);
    }, FOLD_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [open, reduced, mounted]);

  return { mounted, className: foldMotionClass(phase, reduced) };
}

/** Collapse consecutive identical notes (after humanizing) into counted rows. */
function collapseRepeats(notes: string[]): { text: string; count: number }[] {
  const out: { text: string; count: number }[] = [];
  for (const raw of notes) {
    const text = humanizeProviderErrorText(raw);
    const last = out[out.length - 1];
    if (last && last.text === text) last.count += 1;
    else out.push({ text, count: 1 });
  }
  return out;
}

/* ============================================================================
   THE STALL WATCHDOG
   ----------------------------------------------------------------------------
   A live turn that keeps its spinner but produces nothing new is the one wait
   state that must never run forever. Every change of `signature` (new note,
   more reasoning, a tool changing state, answer text growing) re-arms the
   clock; when a full window passes with no change the loader resolves to an
   error row with retry instead of spinning on. Settling clears it, and
   "Keep waiting" re-arms it for one more window.
   ========================================================================= */

/** how long a turn may go without progress before the wait resolves to an error */
export const TURN_STALL_MS = 120_000;

export function useTurnStall({
  active,
  signature,
  limitMs = TURN_STALL_MS,
}: {
  /** a turn is streaming right now */
  active: boolean;
  /** changes whenever the turn made any progress */
  signature: string;
  limitMs?: number;
}): { stalled: boolean; dismissStall: () => void } {
  const [fired, setFired] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setFired(false);
    if (!active) return;
    const id = window.setTimeout(() => setFired(true), limitMs);
    return () => window.clearTimeout(id);
  }, [active, signature, limitMs, attempt]);

  const dismissStall = useCallback(() => setAttempt((n) => n + 1), []);

  return { stalled: active && fired, dismissStall };
}

/* ============================================================================
   SESSION MODULE — turn rows
   ----------------------------------------------------------------------------
   The thread's two voices, kept deliberately calm. User turns: soft
   right-aligned bubbles. Agent turns: a quiet header — just the avatar and
   the name — then the run ledger: every step (progress notes, reasoning,
   tool calls) on one continuous rail with a node per step, the active step
   shimmering, finished runs folding into one summary row. The markdown
   answer follows the ledger, and once everything has settled a single
   hairline footer carries the honest numbers (model, duration, tokens).
   ========================================================================= */

/* A streaming answer renders through IncrementalMarkdown: completed blocks
   parse once, the growing block stays plain text (see markdown-renderer) —
   re-parsing the whole answer on every stream chunk was the hot path. */

/* ——— the upload chips — a user turn's attachments, rendered as quiet
     file chips with their own glyph, size and scan-settle motion ——— */

function TurnAttachments({ turn }: { turn: LiveTurn }) {
  const files = turn.attachments ?? [];
  if (files.length === 0) return null;
  return (
    <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5 pt-1">
      {files.map((file, i) => (
        <span
          key={`${file.name}-${i}`}
          title={`${file.name} · ${formatBytes(file.size ?? 0)}`}
          className="flex h-6 max-w-[220px] items-center gap-1.5 rounded-md border border-border/60 bg-secondary/30 px-1.5 font-mono text-[length:var(--t-11)] text-muted-foreground transition-colors duration-200 hover:border-border hover:text-foreground/80"
        >
          <FileText className="size-3 shrink-0 text-muted-foreground/80" strokeWidth={1.8} aria-hidden />
          <span className="min-w-0 truncate">{file.name}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {formatBytes(file.size ?? 0)}
          </span>
        </span>
      ))}
    </div>
  );
}

/* ——— user turn ——— */

export interface UserTurnRowProps {
  turn: LiveTurn;
  /** edit-and-resend — truncates the log at this turn, hands text back */
  onEdit: (turnId: string) => void;
  /** edit waits for a quiet thread — never offered mid-stream */
  editDisabled: boolean;
  /** this turn just arrived in the live log: play the entrance once */
  enter?: boolean;
  /** the backend task this thread reads: the message menu's verbs need it */
  taskId?: string;
}

export const UserTurnRow = memo(function UserTurnRow({
  turn,
  onEdit,
  editDisabled,
  enter = false,
  taskId,
}: UserTurnRowProps) {
  /* the menu's delete is real on the backend, so the row leaves the log with
     it instead of lingering as a message the session no longer holds */
  const [deleted, setDeleted] = useState(false);
  /* just typed here: it flies up from the box instead of fading in */
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [flies] = useState(() => isLaunched(turn.content));
  useLayoutEffect(() => {
    if (flies && bubbleRef.current) return landMessage(bubbleRef.current, turn.content);
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it lands
  }, []);
  if (deleted) return null;
  return (
    <div className={cn("group flex flex-col items-end", enter && !flies && TURN_ENTER_CLASS)}>
      <div
        ref={bubbleRef}
        title={formatTime(turn.startedAt)}
        className="max-w-[85%] shape-bubble bg-secondary/80 px-3.5 py-2.5 text-[length:var(--t-14)] leading-relaxed text-foreground"
      >
        <span dir="auto" className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{turn.content}</span>
      </div>
      {/* the files this message carried — chips under the bubble */}
      <TurnAttachments turn={turn} />
      {/* copy · edit · … — under the bubble, right-aligned, one hover away */}
      {/* the hover actions sit in the gap below instead of adding to it */}
      <div className="-mb-6 flex items-center gap-0.5">
        <UserTurnActions turn={turn} onEdit={onEdit} disabled={editDisabled} />
        <MessageActionsMenu
          turn={turn}
          authorName="You"
          taskId={taskId}
          align="end"
          onDeleted={() => setDeleted(true)}
        />
      </div>
    </div>
  );
});

/** a finished turn with more than two plain steps folds them into one line */
function foldsItself(turn: LiveTurn): boolean {
  return (
    !turn.streaming &&
    (turn.toolCalls ?? []).filter((c) => !SPECIAL_TOOLS.has(c.tool)).length > 2
  );
}

const SPECIAL_TOOLS = new Set(["todo.write", "subagents.dispatch", "ask.question"]);

/** One-line story of a settled run: "read 6 files, edited 2, ran 3 commands". */
function summarizeCalls(calls: LiveToolCall[]): string {
  let reads = 0;
  let edits = 0;
  let commands = 0;
  let searches = 0;
  for (const call of calls) {
    const kind = resolveActivity(call.tool);
    if (kind === "file-read") reads += 1;
    else if (kind === "file-write" || kind === "code-edit") edits += 1;
    else if (kind === "terminal") commands += 1;
    else if (kind === "web-search" || kind === "browser") searches += 1;
  }
  const parts: string[] = [];
  if (reads) parts.push(`read ${reads} ${reads === 1 ? "file" : "files"}`);
  if (edits) parts.push(`edited ${edits}`);
  if (commands) parts.push(`ran ${commands} ${commands === 1 ? "command" : "commands"}`);
  if (searches) parts.push(`searched ${searches} ${searches === 1 ? "time" : "times"}`);
  return parts.join(", ");
}

function TurnToolCalls({
  calls,
  turn,
  onAnswer,
  answered,
  onRetry,
}: {
  calls: LiveToolCall[];
  turn: LiveTurn;
  onAnswer?: (choice: string) => void;
  answered?: string;
  onRetry?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const reducedMotion = useAppReducedMotion();
  const fold = useFoldMotion(expanded, reducedMotion);
  if (calls.length === 0) return null;

  const plainCalls = calls.filter((c) => !SPECIAL_TOOLS.has(c.tool));
  const plainCount = plainCalls.length;
  const shouldFold = foldsItself(turn);

  const renderCall = (call: LiveToolCall) => {
    if (call.tool === "todo.write") {
      return <PlanCard key={call.id} call={call} turn={turn} />;
    }
    if (call.tool === "subagents.dispatch") {
      return <SubAgentsCard key={call.id} call={call} />;
    }
    if (call.tool === "ask.question") {
      return (
        <QuestionCard
          key={call.id}
          call={call}
          onAnswer={
            onAnswer ??
            ((choice) => {
              console.warn("[QuestionCard] Answer submitted without an onAnswer handler:", choice);
              toast.error("Unable to send answer", {
                description: "This session turn is read-only or no reply handler is attached.",
              });
            })
          }
          canAnswer={!turn.streaming && !!onAnswer}
          answered={answered}
        />
      );
    }
    const i = calls.indexOf(call);
    return (
      <ToolCallCard
        key={call.id}
        call={call}
        index={i + 1}
        total={calls.length}
        onRetry={onRetry}
      />
    );
  };

  const renderSpecial = (call: LiveToolCall) => {
    const status =
      call.status === "running" ? "running" : call.status === "error" ? "error" : "done";
    return (
      <LedgerRow
        key={call.id}
        status={status}
        statusLabel={call.status === "error" ? "Failed" : call.status === "running" ? "Running" : "Done"}
      >
        {renderCall(call)}
      </LedgerRow>
    );
  };

  if (!shouldFold) {
    return (
      <>
        {calls.map((c) => (SPECIAL_TOOLS.has(c.tool) ? renderSpecial(c) : renderCall(c)))}
      </>
    );
  }

  const summary = summarizeCalls(plainCalls);
  const totalMs = plainCalls.reduce((n, c) => n + (c.durationMs || 0), 0);

  return (
    <>
      {calls.map((c) => (SPECIAL_TOOLS.has(c.tool) ? renderSpecial(c) : null))}
      <LedgerRow status="done" statusLabel="Completed">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="group/trigger -mx-1.5 flex min-h-7 w-[calc(100%+0.75rem)] items-center gap-2 rounded-lg px-1.5 py-1 text-left text-[length:var(--t-12)] transition-colors duration-150 ease-out hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none"
        >
          <span className="shrink-0 font-medium text-foreground/80">
            Completed {plainCount} steps
          </span>
          {summary && (
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {summary}
            </span>
          )}
          {totalMs > 0 && (
            <span className="ml-auto shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {formatDuration(totalMs)}
            </span>
          )}
          <ChevronRight
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform duration-150 ease-out",
              expanded && "rotate-90",
            )}
            strokeWidth={1.8}
            aria-hidden
          />
        </button>
      </LedgerRow>
      {fold.mounted && (
        <div className={fold.className}>
          {calls.map((c) => (SPECIAL_TOOLS.has(c.tool) ? null : renderCall(c)))}
        </div>
      )}
    </>
  );
}

/* ——— agent turn ——— */

export interface AgentTurnRowProps {
  turn: LiveTurn;
  agent: OsAgent;
  onRetry: () => void;
  /** re-stream this reply — offered only when this is the last agent turn */
  onRegenerate?: () => void;
  /** answering the turn's clarifying question — sends an ordinary user turn */
  onAnswer?: (choice: string) => void;
  /** the answer the operator already gave this turn's question, if any */
  answered?: string;
  /** opens the review surface for the files this turn changed */
  onReview?: () => void;
  /** the backend task this thread reads: the trace's real steps + usage */
  taskId?: string;
  /** this turn just arrived in the live log: play the entrance once */
  enter?: boolean;
}

export const AgentTurnRow = memo(function AgentTurnRow({
  turn,
  agent,
  onRetry,
  onRegenerate,
  onAnswer,
  answered,
  onReview,
  taskId,
  enter = false,
}: AgentTurnRowProps) {
  const notes = turn.notes ?? [];
  const collapsedNotes = collapseRepeats(notes);
  const lastNote = collapsedNotes.length - 1;
  const hasContent = turn.content.length > 0;
  const toolCalls = turn.toolCalls ?? [];
  const editedFiles = aggregateEdits(toolCalls);

  /* ——— the live activity phase ———
     What the agent is doing right now, shown only while the turn streams
     and before the answer itself starts arriving: the latest running tool
     wins. "Connecting" only ever means the wire is still quiet (no signal
     arrived yet); the gap BETWEEN tools is the agent planning its next
     move, so that reads "Thinking". Hidden once content lands or the turn
     settles.

     The phase is split in two on purpose: THINKING is the word and its dots
     (no named step yet), WORKING is a named tool step in
     -ing form with the elapsed clock beside it. A tool the registry does not
     know is named by its own humanized name, never mislabelled "Planning". */
  const reducedMotion = useAppReducedMotion();
  const runningCall = toolCalls.findLast((c) => c.status === "running");
  const nothingArrivedYet =
    notes.length === 0 &&
    !turn.thinking &&
    toolCalls.length === 0;
  const livePhase: ActivityKind | null =
    !turn.streaming || hasContent
      ? null
      : runningCall
        ? resolveActivity(runningCall.tool)
        : turn.thinking && !turn.thinkingMs
          ? null
          : nothingArrivedYet
            ? "connecting"
            : "thinking";
  const liveMode: "thinking" | "working" | null = livePhase
    ? runningCall
      ? "working"
      : "thinking"
    : null;
  const liveLabel =
    livePhase === "connecting"
      ? "Connecting"
      : runningCall
        ? activityPhaseLabels(runningCall.tool).live
        : ACTIVITY_META[livePhase ?? "thinking"].label;
  const liveDetail =
    livePhase === "connecting"
      ? undefined
      : runningCall?.input || undefined;
  const showLiveLine = !!turn.streaming && !hasContent;

  const asking = useWaitingStore(
    (s) => !!taskId && Object.values(s.items).some((item) => item.taskId === taskId),
  );

  /* the watchdog: any progress re-arms it; a silent window resolves the
     live line to an error row with retry instead of an eternal spinner */
  const progressSignature = [
    turn.content.length,
    turn.thinking?.length ?? 0,
    turn.thinkingMs ?? 0,
    notes.length,
    toolCalls.length,
    toolCalls.map((c) => c.status).join(""),
  ].join("|");
  const { stalled, dismissStall } = useTurnStall({
    /* waiting for a person is not a stall */
    active: !!turn.streaming && !asking,
    signature: progressSignature,
  });

  /* the live row yields to the ThinkingBlock's own row while reasoning
     streams (one status, never two), and to the stall error once fired.
     It also yields while a tool runs: the tool card is that step's one
     status and carries its own measured clock, so the live row must not
     repeat the same phase word with a second (turn-level) timer beside it. */
  const liveOwnedElsewhere =
    runningCall !== undefined || (turn.thinking !== undefined && liveMode === "thinking");
  const liveRowVisible =
    showLiveLine && !stalled && liveMode !== null && !liveOwnedElsewhere;
  const elapsedSec = useElapsedSeconds(
    liveRowVisible ? turn.startedAt : undefined,
    liveRowVisible,
  );

  /* one stable polite region per turn: the step changes are announced, the
     ticking clock is not (it sits outside the region) */
  const liveAnnouncement = stalled
    ? "The agent stopped reporting progress"
    : turn.streaming
      ? hasContent
        ? "Writing the answer"
        : liveLabel
      : "";

  const ledgerRows =
    collapsedNotes.length +
    (turn.thinking ? 1 : 0) +
    toolCalls.length +
    (liveRowVisible || (showLiveLine && stalled) ? 1 : 0);
  /* waiting for the first word is not a step: it gets a line, not a fold */
  const waitingOnly = ledgerRows === 1 && liveRowVisible && livePhase === "connecting";
  const hasTrace = ledgerRows > 0;

  /* the trace can always be folded back to one line — the run keeps
     working behind the fold; reopening shows the same live ledger */
  const [traceOpen, setTraceOpen] = useState(true);
  const traceFold = useFoldMotion(traceOpen, reducedMotion);
  /* the finished steps already fold into one line: a second fold above it
     would only say the same thing twice */
  const foldInside = foldsItself(turn);
  const traceLabel =
    toolCalls.length > 0
      ? `Ran ${toolCalls.length} ${toolCalls.length === 1 ? "tool" : "tools"}`
      : turn.thinking
        ? "Thought"
        : "Run steps";

  /* settled — the moment the honest numbers earn their quiet footer */
  const settled = !turn.streaming;
  /* deleting through the menu is real on the backend: the row leaves the log */
  const [deleted, setDeleted] = useState(false);
  if (deleted) return null;

  return (
    <article className={cn("group space-y-2.5", enter && TURN_ENTER_CLASS)}>
      {/* header — avatar and name, nothing else; the numbers wait below */}
      <header className="flex items-center gap-2">
        <AgentFace agent={agent} size={24} />
        <span className="text-[length:var(--t-13)] font-medium text-foreground">
          {agent.name}
        </span>
      </header>

      {/* the step word stays readable to assistive tech on navigation, but it
          is not a second live region: the composer's live-strip island is the
          one role=status for the run, so nothing is announced twice */}
      <span data-turn-announcement className="sr-only">
        {liveAnnouncement}
      </span>

      {/* the run ledger — notes, live line, reasoning and tool calls share one
          rail; the active step shimmers, settled steps show the check node.
          One arrow above it folds the whole trace to a single quiet line. */}
      {hasTrace && (
        <>
          {!waitingOnly && !foldInside && <button
            type="button"
            onClick={() => setTraceOpen((v) => !v)}
            aria-expanded={traceOpen}
            className="-ml-1.5 inline-flex h-7 items-center gap-1.5 rounded-lg px-1.5 text-[length:var(--t-12)] text-muted-foreground transition-colors duration-150 ease-out hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none"
          >
            <ChevronRight
              className={cn(
                "size-3 shrink-0 transition-transform duration-150 ease-out",
                traceOpen && "rotate-90",
              )}
              strokeWidth={1.8}
              aria-hidden
            />
            <span>{traceLabel}</span>
          </button>}
          {(foldInside || traceFold.mounted) && (
        <div className={foldInside ? undefined : traceFold.className}>
        <RunLedger rows={ledgerRows}>
          {/* streamed progress notes — consecutive identical notes (retry
              attempts re-emitting the same line) collapse into one row with
              a ×N count; text is humanized so raw provider JSON can't leak */}
          {collapsedNotes.map((entry, i) => {
            const active = !!turn.streaming && i === lastNote;
            return (
              <LedgerRow
                key={`${i}-${entry.text}`}
                status={active ? "running" : "done"}
                statusLabel={active ? "In progress" : "Done"}
                /* a live note arrives one at a time and fades in; a settled
                   turn's notes are history and stay still */
                className={cn(
                  turn.streaming && "animate-fade-in motion-reduce:animate-none",
                )}
              >
                <div
                  className={cn(
                    "flex min-h-7 items-center py-1 text-[length:var(--t-12)]",
                    active ? "text-foreground/85" : "text-muted-foreground",
                  )}
                >
                  <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                    {entry.text}
                    {entry.count > 1 && (
                      <span className="text-muted-foreground"> ×{entry.count}</span>
                    )}
                  </span>
                </div>
              </LedgerRow>
            );
          })}

          {/* live phase row — the flat house "what's happening now" while the
              turn is in flight: THINKING is quiet text + dots, WORKING is the
              named step in -ing form plus the elapsed clock after 3s, and the
              running tool's input when there is one. A turn that goes silent
              past the watchdog resolves to the error row below instead. */}
          {liveRowVisible && (
            <LedgerRow
              status="running"
              statusLabel={liveMode === "working" ? "Working" : "Thinking"}
            >
              <div
                data-live-mode={liveMode ?? undefined}
                className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-0.5 py-1 text-[length:var(--t-12)]"
              >
                <span
                  data-live-step
                  className={cn(
                    "font-medium",
                    "text-foreground",
                    !reducedMotion && "shine-text",
                  )}
                >
                  {liveLabel}…
                </span>
                {liveMode === "thinking" && (
                  <span aria-hidden data-live-dots className="inline-flex items-center gap-0.5">
                    {[0, 1, 2].map((i) => (
                      <span
                        key={i}
                        className={cn(
                          "size-0.5 rounded-full bg-muted-foreground/70",
                          !reducedMotion && "animate-pulse-dot",
                        )}
                        style={{ animationDelay: `${i * 160}ms` }}
                      />
                    ))}
                  </span>
                )}
                {elapsedSec > 0 && (
                  <span className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {elapsedSec}s
                  </span>
                )}
                {liveDetail && (
                  <span className="min-w-0 truncate text-muted-foreground">
                    {liveDetail}
                  </span>
                )}
              </div>
            </LedgerRow>
          )}

          {/* the watchdog's verdict: no progress for the whole window, so the
              spinner stops and the turn reads as an error with retry (and a
              way to give it one more window) instead of waiting forever */}
          {showLiveLine && stalled && (
            <LedgerRow status="error" statusLabel="Stalled">
              <div data-turn-stalled className="flex min-h-7 flex-wrap items-center gap-2 py-1">
                <TurnErrorNotice
                  className="min-w-0 flex-1"
                  message="The agent stopped reporting progress. It may be stuck on a long step."
                  onRetry={() => {
                    dismissStall();
                    onRetry();
                  }}
                />
                <button
                  type="button"
                  onClick={dismissStall}
                  className="shrink-0 text-[length:var(--t-11)] text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  Keep waiting
                </button>
              </div>
            </LedgerRow>
          )}

          {/* reasoning */}
          {turn.thinking && (
            <ThinkingBlock
              thinking={turn.thinking}
              durationMs={turn.thinkingMs ?? turn.durationMs}
              defaultOpen={!!turn.streaming}
              streaming={!!turn.streaming && !hasContent && !turn.thinkingMs && !stalled}
            />
          )}

          {/* tool calls — ledger rows; three tools earn their own cards: the
              working plan (a live checklist), the crew sweep (live
              sub-agents), and the clarifying question (the answer fork).
              Settled multi-step runs (>2 plain tool calls) fold into one
              summary row ("Completed 4 steps · read 6 files, edited 2"). */}
          <TurnToolCalls
            calls={toolCalls}
            turn={turn}
            onAnswer={onAnswer}
            answered={answered}
            onRetry={onRetry}
          />
        </RunLedger>
        </div>
          )}
        </>
      )}

      {/* what the turn left behind — the file edits its tools actually
          reported, and the background jobs its job_output calls observed */}
      <EditedFilesCard files={editedFiles} onReview={onReview} />
      <BackgroundTaskRows calls={toolCalls} live={!!turn.streaming} />

      {/* the answer */}
      {(hasContent || turn.streaming) && turn.error?.trim() !== turn.content.trim() && (
        <div data-turn-answer className="os-markdown text-[length:var(--t-14)] leading-relaxed">
          {hasContent ? (
            turn.streaming ? (
              <IncrementalMarkdown content={turn.content} />
            ) : (
              <MarkdownRenderer content={turn.content} />
            )
          ) : null}
          {/* the typing cue while text streams; it retires the moment the turn
              settles and the provenance receipt takes its place */}
          {turn.streaming && (
            <span data-streaming-caret className="streaming-caret" aria-hidden />
          )}
        </div>
      )}

      {/* settled footer — the provenance receipt: model, duration, tokens,
          the second it settled, the steps it took. One muted mono line, but
          now the line is evidence (see ./turn-provenance) */}
      {settled && (
        <TracePanel
          turn={turn}
          taskId={taskId}
          receipt={
            <TurnProvenance turn={turn} onRegenerate={onRegenerate}>
              {turn.proof && <CheckedNote proof={turn.proof} taskId={taskId} />}
            </TurnProvenance>
          }
        />
      )}

      {/* settled actions — copy · thumbs · regenerate · … , one hover away */}
      {settled && !turn.error && turn.content.trim().length > 0 && (
        <div className="flex items-center gap-0.5">
          <AgentTurnActions
            turn={turn}
            agentName={agent.name}
            onRegenerate={onRegenerate}
            overflow={null}
          />
          <MessageActionsMenu
            turn={turn}
            authorName={agent.name}
            taskId={taskId}
            onDeleted={() => setDeleted(true)}
          />
        </div>
      )}

      {/* honest stream fault — a compact notice with the retry that
          resolves it, and the real next steps when the sensitivity gate
          blocked the request */}
      {turn.error && <TurnErrorNotice message={turn.error} onRetry={onRetry} />}
    </article>
  );
});

/* ——— system / tool rows (rare in the log — a quiet centered notice, no box) ——— */

export function SystemTurnRow({ turn, enter = false }: { turn: LiveTurn; enter?: boolean }) {
  return (
    <SiMessage
      variant="system"
      className={cn("py-0", enter && TURN_ENTER_CLASS)}
    >
      <span
        dir="auto"
        className="whitespace-pre-wrap text-[length:var(--t-11)] normal-case leading-relaxed tracking-normal text-muted-foreground"
      >
        {turn.content}
      </span>
    </SiMessage>
  );
}
