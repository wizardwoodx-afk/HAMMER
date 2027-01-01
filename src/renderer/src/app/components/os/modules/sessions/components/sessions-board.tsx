"use client";

/* ============================================================================
   SESSIONS — Board (kanban by status)
   ----------------------------------------------------------------------------
   One column per live status — running / waiting / sleeping / done / error —
   with queued sessions folded into waiting (labeled). Cards drag between
   columns with @dnd-kit; a drop rewrites a LOCAL preview map
   (sessionId → status) that never persists. The task update API has no
   status field, so the board says "view only" out loud instead of pretending
   the move was saved. Column memory is kept in module scope so it survives
   the module's unmount/remount while the workspace stays open.
   ========================================================================= */

import { useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  pointerWithin,
  rectIntersection,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { toast } from "@/lib/orbit-toast";
import { formatCost, StatusBadge, TagChip } from "@/components/os/primitives";
import type {
  OsAgent,
  OsSessionSummary,
  OsSpace,
  SessionStatus,
} from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { BoardCard, BoardDragCard } from "./board-card";

/* ————————————————————————————————————————————————————————
   Columns — queued folds into waiting (and says so)
   ———————————————————————————————————————————————————————— */

type BoardColumn = "running" | "waiting" | "sleeping" | "done" | "error";

const BOARD_COLUMNS: BoardColumn[] = ["running", "waiting", "sleeping", "done", "error"];

const COLUMN_HINTS: Partial<Record<BoardColumn, string>> = {
  running: "on the computer now",
  waiting: "needs a human turn",
  sleeping: "idle, will wake on input",
  done: "finished cleanly",
  error: "needs attention",
};

/** queued sessions ride in the waiting column. */
function columnOfStatus(status: SessionStatus): BoardColumn {
  if (status === "queued") return "waiting";
  if ((BOARD_COLUMNS as string[]).includes(status)) return status as BoardColumn;
  return "done";
}

/* ————————————————————————————————————————————————————————
   Collision detection — kanban-precise:
     1. pointer within a droppable (a card or a column) wins outright,
        so the drop follows the cursor, never a corner-distance coin flip;
     2. else the dragged card intersecting a droppable;
     3. ties are broken with closestCorners among the shortlisted set.
   ———————————————————————————————————————————————————————— */

const kanbanCollision: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  if (within.length > 0) {
    if (within.length === 1) return within;
    const ids = within.map((c) => c.id);
    return closestCorners({
      ...args,
      droppableContainers: args.droppableContainers.filter((c) => ids.includes(c.id)),
    });
  }
  const intersections = rectIntersection(args);
  if (intersections.length > 1) {
    const ids = intersections.map((c) => c.id);
    return closestCorners({
      ...args,
      droppableContainers: args.droppableContainers.filter((c) => ids.includes(c.id)),
    });
  }
  return intersections;
};

/* ————————————————————————————————————————————————————————
   Module-scope memory — survives module unmount/remount,
   resets on a hard reload, never touches the data layer
   ———————————————————————————————————————————————————————— */

let boardStatusMemory: Record<string, SessionStatus> = {};

/* ————————————————————————————————————————————————————————
   Column
   ———————————————————————————————————————————————————————— */

function BoardColumnView({
  column,
  sessions,
  queuedCount,
  agents,
  spaces,
  starredIds,
  suppressClick,
}: {
  column: BoardColumn;
  sessions: OsSessionSummary[];
  queuedCount: number;
  agents: Map<string, OsAgent>;
  spaces: Map<string, OsSpace>;
  starredIds: ReadonlySet<string>;
  suppressClick: () => boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${column}` });
  const cost = sessions.reduce((sum, s) => sum + s.usage.cost, 0);

  return (
    <section
      ref={setNodeRef}
      aria-label={`${column} column, ${sessions.length} sessions`}
      className={cn(
        "flex h-full min-h-0 w-[17rem] shrink-0 flex-col rounded-xl border transition-[background-color,border-color] duration-200 ease-out",
        isOver ? "border-ring/40 bg-ring/[0.05]" : "border-border bg-secondary/25",
      )}
    >
      {/* header — badge + count + queued hint + column cost */}
      <header className="flex items-center gap-2 border-b border-border px-3 py-2.5">
        {/* calm by law: the column badge never pulses — the list is a ledger,
            motion lives in the open session alone */}
        <StatusBadge status={column} pulse={false} />
        <span className="text-[length:var(--t-11)] font-semibold tabular-nums text-muted-foreground">
          {sessions.length}
        </span>
        {column === "waiting" && queuedCount > 0 && (
          <TagChip className="border-border bg-secondary/60">
            {queuedCount} queued
          </TagChip>
        )}
        <span className="ml-auto text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {cost > 0 && formatCost(cost)}
        </span>
      </header>
      <p className="px-3 pt-1.5 text-[length:var(--t-11)] text-muted-foreground">
        {COLUMN_HINTS[column]}
      </p>

      {/* cards — vertical scroll inside the column */}
      <SortableContext items={sessions.map((s) => s.id)} strategy={verticalListSortingStrategy}>
        <div className="scrollbar-minimal flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
          {sessions.map((session) => (
            <BoardCard
              key={session.id}
              session={session}
              agent={agents.get(session.agentId)}
              space={session.spaceId ? spaces.get(session.spaceId) : undefined}
              starred={starredIds.has(session.id)}
              suppressClick={suppressClick}
            />
          ))}
          {sessions.length === 0 && (
            <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border/80 px-3 py-6 text-center text-[length:var(--t-11)] text-muted-foreground">
              Drop here
            </div>
          )}
        </div>
      </SortableContext>
    </section>
  );
}

/* ————————————————————————————————————————————————————————
   Board
   ———————————————————————————————————————————————————————— */

export function SessionsBoard({
  sessions,
  agents,
  spaces,
  starredIds,
}: {
  /** pre-filtered session window (already overridden, if any) */
  sessions: OsSessionSummary[];
  agents: OsAgent[];
  spaces: OsSpace[];
  starredIds: ReadonlySet<string>;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, SessionStatus>>(
    () => boardStatusMemory,
  );
  /** true between drag start and the trailing click after drag end */
  const justDraggedRef = useRef(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const agentById = useMemo(() => {
    const map = new Map<string, OsAgent>();
    for (const a of agents) map.set(a.id, a);
    return map;
  }, [agents]);

  const spaceById = useMemo(() => {
    const map = new Map<string, OsSpace>();
    for (const sp of spaces) map.set(sp.id, sp);
    return map;
  }, [spaces]);

  /* apply local overrides, then fold statuses into columns */
  const effective = useMemo(
    () =>
      sessions.map((s) => {
        const override = overrides[s.id];
        return override && override !== s.status ? { ...s, status: override } : s;
      }),
    [sessions, overrides],
  );

  const byId = useMemo(() => {
    const map = new Map<string, OsSessionSummary>();
    for (const s of effective) map.set(s.id, s);
    return map;
  }, [effective]);

  const columns = useMemo(() => {
    const map = new Map<BoardColumn, { sessions: OsSessionSummary[]; queued: number }>();
    for (const col of BOARD_COLUMNS) map.set(col, { sessions: [], queued: 0 });
    for (const s of effective) {
      const col = columnOfStatus(s.status);
      const bucket = map.get(col);
      if (!bucket) continue;
      bucket.sessions.push(s);
      if (s.status === "queued") bucket.queued += 1;
    }
    /* newest first inside every column */
    for (const bucket of map.values()) {
      bucket.sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    return map;
  }, [effective]);

  const activeSession = activeId ? byId.get(activeId) : undefined;

  function onDragStart(event: DragStartEvent) {
    justDraggedRef.current = true;
    setActiveId(String(event.active.id));
  }

  function onDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    setActiveId(null);
    /* release the click-suppression a tick after the trailing click */
    window.setTimeout(() => {
      justDraggedRef.current = false;
    }, 80);

    if (!over) return;

    const sessionId = String(active.id);
    const session = byId.get(sessionId);
    if (!session) return;

    /* the drop target is either a column or a card inside one */
    const overId = String(over.id);
    let target: BoardColumn;
    if (overId.startsWith("col:")) {
      target = overId.slice(4) as BoardColumn;
    } else {
      const overSession = byId.get(overId);
      if (!overSession) return;
      target = columnOfStatus(overSession.status);
    }

    const source = columnOfStatus(session.status);
    if (target === source) return;

    /* local preview only — the task update API has no status field */
    setOverrides((prev) => {
      const next = { ...prev, [sessionId]: target };
      boardStatusMemory = next;
      return next;
    });
    toast(`Moved to ${target} (view only)`, {
      description: "The board preview changes; the session's real status is untouched and resets on reload.",
    });
  }

  function onDragCancel() {
    setActiveId(null);
    window.setTimeout(() => {
      justDraggedRef.current = false;
    }, 80);
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={kanbanCollision}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
    >
      <div className="flex h-full min-h-0 flex-col">
        <p className="flex shrink-0 items-center gap-2 px-4 pb-2 text-[length:var(--t-11)] text-muted-foreground sm:px-6">
          <span className="rounded-[var(--shape-control)] border border-border bg-secondary/60 px-2 py-0.5 font-medium ">
            view only
          </span>
          Column moves preview on this board; the task's real status comes from the runtime.
        </p>

        <div
          className="scrollbar-minimal flex min-h-0 flex-1 items-stretch gap-3 overflow-x-auto px-4 pb-4 sm:px-6"
          role="list"
          aria-label="Sessions by status"
        >
          {BOARD_COLUMNS.map((column) => {
            const bucket = columns.get(column)!;
            return (
              <BoardColumnView
                key={column}
                column={column}
                sessions={bucket.sessions}
                queuedCount={bucket.queued}
                agents={agentById}
                spaces={spaceById}
                starredIds={starredIds}
                suppressClick={() => justDraggedRef.current}
              />
            );
          })}
        </div>
      </div>

      <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" }}>
        {activeSession ? (
          <BoardDragCard
            session={activeSession}
            agent={agentById.get(activeSession.agentId)}
            space={activeSession.spaceId ? spaceById.get(activeSession.spaceId) : undefined}
            starred={starredIds.has(activeSession.id)}
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
