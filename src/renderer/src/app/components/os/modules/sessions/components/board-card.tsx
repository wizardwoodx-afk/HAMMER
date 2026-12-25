"use client";

/* ============================================================================
   SESSIONS — Board card
   ----------------------------------------------------------------------------
   The kanban card: one session, one computer, one column. The card itself is
   a <button> (click → openSession) and carries the sortable drag listeners;
   during a drag the DndContext lifts an inert clone into a DragOverlay.
   ========================================================================= */

import { memo } from "react";
import { Pin } from '@/components/ui/icons';
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  formatCost,
  SourceBadge,
  TagChip,
  timeAgo,
} from "@/components/os/primitives";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type { OsAgent, OsSessionSummary, OsSpace } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { sessionMeta, useSessionFacts } from "./session-facts";
import { AgentFace } from "@/components/os/modules/session/agent-face";

/* ————————————————————————————————————————————————————————
   Card body — shared by the live card and the drag overlay
   ———————————————————————————————————————————————————————— */

function CardBody({
  session,
  agent,
  space,
  starred,
  dragging,
}: {
  session: OsSessionSummary;
  agent: OsAgent | undefined;
  space: OsSpace | undefined;
  starred: boolean;
  dragging?: boolean;
}) {
  const facts = useSessionFacts(session);
  const meta = sessionMeta(session, facts);
  return (
    <div className="flex min-w-0 flex-col gap-2 p-3 text-left">
      {/* title + pin */}
      <div className="flex items-start gap-2">
        <span
          className={cn(
            "min-w-0 flex-1 text-[length:var(--t-13)] font-medium leading-snug tracking-tight",
            dragging ? "text-foreground" : "text-foreground/90",
          )}
        >
          {session.title}
        </span>
        {starred && (
          <Pin
            aria-label="Pinned"
            className="mt-0.5 size-3 shrink-0 fill-current text-ring"
            strokeWidth={1.7}
          />
        )}
      </div>

      {/* agent + source + space */}
      <div className="flex items-center gap-1.5">
        {agent && (
          <AgentFace agent={agent} size={18} />
        )}
        <span className="min-w-0 truncate text-[length:var(--t-11)] text-muted-foreground">
          {agent?.name ?? session.agentId}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <SourceBadge source={session.source} />
          {space && (
            <TagChip colorToken={space.colorToken} className="max-w-24">
              <span className="truncate">{space.name}</span>
            </TagChip>
          )}
        </span>
      </div>

      {/* numeric footer — turns · cost · age, only what was measured (a
          placeholder zero says nothing instead of claiming "0 turns") */}
      <div className="flex items-center gap-1.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
        {meta.turns !== null && (
          <>
            <span>{meta.turns} turn{meta.turns === 1 ? "" : "s"}</span>
            <span aria-hidden className="text-border">·</span>
          </>
        )}
        {meta.cost !== null && (
          <>
            <span className="text-foreground/75">{formatCost(meta.cost)}</span>
            <span aria-hidden className="text-border">·</span>
          </>
        )}
        <span className="ml-auto">{timeAgo(session.updatedAt)}</span>
      </div>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Sortable card — a <button> wearing dnd listeners
   ———————————————————————————————————————————————————————— */

function BoardCardImpl({
  session,
  agent,
  space,
  starred,
  suppressClick,
}: {
  session: OsSessionSummary;
  agent: OsAgent | undefined;
  space: OsSpace | undefined;
  starred: boolean;
  /** ref flag true right after a drag, so the trailing click is dropped */
  suppressClick: () => boolean;
}) {
  const openSession = useSelfImpulse((s) => s.openSession);
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: session.id });

  return (
    <button
      ref={setNodeRef}
      type="button"
      style={{ transform: CSS.Translate.toString(transform), transition }}
      onClick={() => {
        if (suppressClick()) return;
        openSession(session.id);
      }}
      aria-label={`Open session: ${session.title}`}
      className={cn(
        "panel-surface group rounded-xl text-left shadow-none transition-[background-color,border-color,box-shadow] duration-200 ease-out",
        "cursor-grab active:cursor-grabbing hover:border-foreground/20 hover:bg-accent/40 active:scale-[0.99]",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        isDragging && "opacity-40",
      )}
      {...attributes}
      {...listeners}
    >
      <CardBody session={session} agent={agent} space={space} starred={starred} />
    </button>
  );
}

export const BoardCard = memo(BoardCardImpl);

/* ————————————————————————————————————————————————————————
   Drag overlay clone — inert, slightly lifted, never interactive
   ———————————————————————————————————————————————————————— */

export function BoardDragCard({
  session,
  agent,
  space,
  starred,
}: {
  session: OsSessionSummary;
  agent: OsAgent | undefined;
  space: OsSpace | undefined;
  starred: boolean;
}) {
  return (
    <div className="panel-surface w-64 rotate-[1.5deg] rounded-xl shadow-lg shadow-foreground/10 ring-1 ring-ring/25">
      <CardBody session={session} agent={agent} space={space} starred={starred} dragging />
    </div>
  );
}
