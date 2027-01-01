"use client";

import { Fragment, useMemo, useRef, useState } from "react";
import { ChevronDown } from '@/components/ui/icons';
import type { OsAgent, OsSessionDetail } from "@/lib/types/selfimpulse";
import {
  formatDate,
  formatTime,
} from "@/components/os/primitives";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import { cn } from "@/lib/utils";
import { agentOrLocal, PRIMARY_AGENT_ID } from "./local-agent";
import { TargetModeStrip } from "./target-card";
import { AgentTurnRow, SystemTurnRow, UserTurnRow } from "./turn-rows";
import type { LiveTurn } from "./use-live-session";

/* ============================================================================
   SESSION MODULE — the thread
   ----------------------------------------------------------------------------
   The turn log itself (seeded + live turns, rendered in order) and the
   "jump to latest" affordance that appears when the reader scrolls up.
   ========================================================================= */

/** A turn that names nobody in particular was answered by the agent the
 *  header shows: one chat never wears two faces for the same reply. */
export function agentForTurn(
  turn: Pick<LiveTurn, "agentId">,
  sessionAgentId: string,
): OsAgent {
  const named = turn.agentId && turn.agentId !== PRIMARY_AGENT_ID ? turn.agentId : null;
  return agentOrLocal(named ?? sessionAgentId);
}

/* ——— the session's opening hairline: when it started, and what woke it ——— */

export function ThreadIntro({ session }: { session: OsSessionDetail }) {
  return (
    <div
      className="flex items-center justify-center gap-2 pb-1"
      role="separator"
      aria-label={`Session started ${formatDate(session.startedAt)}`}
    >
      <span className="text-[length:var(--t-11)] font-medium tabular-nums text-muted-foreground">
        {formatDate(session.startedAt)} · {formatTime(session.startedAt)}
      </span>
      {session.handoffFrom && (
        <span className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          via {session.handoffFrom}
        </span>
      )}
    </div>
  );
}

export interface TurnListProps {
  turns: LiveTurn[];
  sessionAgentId: string;
  onRetry: () => void;
  /** re-stream the last agent reply (Regenerate) */
  onRegenerate: () => void;
  /** truncate the log at a user turn and hand its text to the composer */
  onEditTurn: (turnId: string) => void;
  /** false while a reply streams — edit waits for a quiet thread */
  canInteract: boolean;
  /** answering a clarifying question — sends an ordinary user turn */
  onAnswer?: (choice: string) => void;
  /** opens the review surface for the files agent turns changed */
  onReview?: () => void;
  /** the backend task this thread reads: the trace's real steps + usage */
  taskId?: string;
}

const INITIAL_TURNS = 10;
const BATCH_TURNS = 8;

/* A long message body is one worth folding: more than six source lines,
   or a single wrapped paragraph long enough to run past six lines. */
function isLongMessage(content: string): boolean {
  return content.split("\n").length > 6 || content.length > 600;
}

export function TurnList({
  turns,
  sessionAgentId,
  onRetry,
  onRegenerate,
  onEditTurn,
  canInteract,
  onAnswer,
  onReview,
  taskId,
}: TurnListProps) {
  const [visibleCount, setVisibleCount] = useState(INITIAL_TURNS);
  /* collapse-long-messages: per-turn expand state, keyed by turn id */
  const collapseLongMessages = useSelfImpulse((s) => s.collapseLongMessages);
  const [expandedTurns, setExpandedTurns] = useState<Record<string, boolean>>(
    {},
  );
  /* The history boundary: every id already in the log when the thread
     mounted is history and never animates; only ids that appear later (a
     send, a retry, a stream's first turn) earn the entrance. Captured once,
     so re-renders - and StrictMode's double render - can never reclassify a
     row, and a turn keeps its one entrance for its whole life (streaming
     tokens update the same element, they never restart it). */
  const historyIds = useRef<Set<string> | null>(null);
  if (historyIds.current === null) {
    historyIds.current = new Set(turns.map((turn) => turn.id));
  }
  const reducedMotion = useAppReducedMotion();
  const hiddenCount = Math.max(0, turns.length - visibleCount);
  const visibleTurns = hiddenCount > 0 ? turns.slice(hiddenCount) : turns;

  /* regenerate belongs to the last agent turn alone — the thread stays linear */
  let lastAgentId: string | null = null;
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]!.role === "agent") {
      lastAgentId = turns[i]!.id;
      break;
    }
  }

  /* the answer a turn's question already received — the first user turn
     after it, so the question card settles into its receipt the moment
     the thread moves on. One reverse pass over the log (the per-turn
     findIndex scan was O(n²) on every streaming frame). */
  const answerAfter = useMemo(() => {
    const answers = new Map<string, string>();
    let nextUser: string | undefined;
    for (let i = turns.length - 1; i >= 0; i--) {
      const turn = turns[i]!;
      if (turn.role === "user") {
        nextUser = turn.content;
      } else if (nextUser !== undefined) {
        answers.set(turn.id, nextUser);
      }
    }
    return answers;
  }, [turns]);

  return (
    <>
      {hiddenCount > 0 && (
        <div className="flex justify-center pb-1">
          <button
            type="button"
            onClick={() => setVisibleCount((c) => c + BATCH_TURNS)}
            className="inline-flex items-center gap-1.5 rounded-[var(--shape-chip)] border border-border/60 bg-secondary/45 px-3 py-1 text-[length:var(--t-11)] font-medium tabular-nums text-muted-foreground transition-[color,background-color,border-color,transform] duration-150 ease-out hover:border-border hover:bg-secondary hover:text-foreground active:scale-[0.97] active:duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none"
          >
            Load earlier turns ({Math.min(BATCH_TURNS, hiddenCount)} of {hiddenCount})
          </button>
        </div>
      )}
      {visibleTurns.map((turn) => {
        const seen = historyIds.current;
        const enter = !reducedMotion && seen !== null && !seen.has(turn.id);
        const row =
          turn.role === "user" ? (
            <UserTurnRow
              turn={turn}
              onEdit={onEditTurn}
              editDisabled={!canInteract}
              enter={enter}
              taskId={taskId}
            />
          ) : turn.role === "agent" ? (
            <AgentTurnRow
              turn={turn}
              agent={agentForTurn(turn, sessionAgentId)}
              onRetry={onRetry}
              onRegenerate={turn.id === lastAgentId ? onRegenerate : undefined}
              onAnswer={turn.id === lastAgentId ? onAnswer : undefined}
              answered={answerAfter.get(turn.id)}
              onReview={onReview}
              taskId={taskId}
              enter={enter}
            />
          ) : (
            <SystemTurnRow turn={turn} enter={enter} />
          );

        /* collapse long messages: settled user/agent bodies fold to their
           first ~6 lines behind an Expand affordance — streaming turns
           are never clamped, and untouched turns render exactly as before */
        const collapsible =
          collapseLongMessages &&
          !turn.streaming &&
          turn.role !== "system" &&
          isLongMessage(turn.content);
        if (!collapsible) return <Fragment key={turn.id}>{row}</Fragment>;

        const expanded = expandedTurns[turn.id] ?? false;
        return (
          <div
            key={turn.id}
            data-turn-fold={expanded ? "open" : "folded"}
            className={cn(
              /* the fold is line-aware: -webkit-line-clamp ends ON a line
                 boundary, so the last visible line keeps its descenders (the
                 full text stays in the DOM for assistive tech). A fixed
                 max-height and a second overflow-hidden used to sit here and
                 cut the sixth line through the glyphs - the answer's line
                 height varies per block (text, list, heading), so any rem
                 ceiling lands mid-line for some message. Never again. */
              !expanded &&
                "[&_.os-markdown]:line-clamp-6 [&_.shape-bubble]:line-clamp-6",
            )}
          >
            {row}
            <div
              className={cn(
                "flex pt-1",
                turn.role === "user" ? "justify-end" : "justify-start",
              )}
            >
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() =>
                  setExpandedTurns((prev) => ({
                    ...prev,
                    [turn.id]: !expanded,
                  }))
                }
                className="inline-flex items-center gap-1.5 rounded-[var(--shape-chip)] border border-border/60 bg-secondary/45 px-3 py-1 text-[length:var(--t-11)] font-medium text-muted-foreground transition-[color,background-color,border-color,transform] duration-150 ease-out hover:border-border hover:bg-secondary hover:text-foreground active:scale-[0.97] active:duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none"
              >
                {expanded ? "Show less" : "Expand"}
                <ChevronDown
                  className={cn(
                    "size-3 shrink-0 transition-transform duration-200 ease-out",
                    expanded && "rotate-180",
                  )}
                  strokeWidth={1.8}
                  aria-hidden
                />
              </button>
            </div>
          </div>
        );
      })}
      {taskId && <TargetModeStrip taskId={taskId} className="mt-1" />}
    </>
  );
}
