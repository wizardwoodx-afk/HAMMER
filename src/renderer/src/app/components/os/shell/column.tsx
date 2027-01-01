"use client";

/* The column. Work first: who you have, what waits, what is running, what you
   did lately. The places you can go sit at its foot, always named, always in
   the same spot. */

import { useEffect, useMemo, useState, type CSSProperties, type ElementType, type KeyboardEvent, type ReactNode } from "react";
import { LayoutGroup, motion } from "framer-motion";
import { ArrowLeft, ArrowUpRight, GripVertical, Plus, Users } from "@/components/ui/icons";
import { AgentAvatar, type AgentPresence } from "@/components/os/modules/agents/agent-avatar";
import { avatarColour } from "@/components/os/modules/agents/agent-avatar-data";
import { compactTimeAgo, type AgentRowModel } from "@/components/os/modules/agents/agent-sidebar-row";
import { useNotices } from "@/lib/stores/notice-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import { useWaitingStore } from "@/lib/stores/waiting-store";
import type { OsSessionSummary } from "@/lib/types/selfimpulse";
import { useWork } from "@/lib/work-record";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import { openSessionById } from "@/lib/stores/os-store";
import { SPRING_RAIL } from "@/lib/motion/physics";
import { SPRING } from "@renderer/motion/timing";
import { Face, useCast } from "../modules/live/cast";
import {
  elapsedLabel,
  isLiveWorking,
  SessionRowActions,
  type SessionRowActionsState,
} from "./chat-row-actions";
import { PlaceGlyph } from "./place-glyphs";
import {
  faceSizeFor,
  moveByKey,
  orderAgents,
  useAgentMatrix,
} from "./agent-matrix";
import type { SidebarSessionRow } from "./session-rows";
import { AgentChatHistoryModal } from "./agent-chat-history-modal";
import "./column.css";

const FOCUS = "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";

/* ——— the team ——— */

export interface TeamGroup {
  id: string;
  name: string;
}

/**
 * The team as one list, in the owner's order. Picking a row opens that
 * agent's chats in the column (the drill); its + starts a fresh chat without
 * leaving. Rows drag directly, or pick one up with Space and move it with the
 * arrow keys (Escape puts it back). The keys appear when the row is hovered or
 * holds focus. The order is kept (agent-matrix.ts).
 */
export function Team({
  agents,
  groups,
  rows,
  live,
  openAgentId,
  openGroupId,
  onOpen,
  onOpenGroup,
  onNew,
  onNewChat,
  onDelete: _onDelete,
  deletableIds: _deletableIds,
}: {
  agents: readonly AgentRowModel[];
  groups: readonly TeamGroup[];
  rows: readonly SidebarSessionRow[];
  live: ReadonlyMap<string, OsSessionSummary>;
  openAgentId: string | null;
  openGroupId: string | null;
  onOpen: (id: string) => void;
  onOpenGroup: (id: string) => void;
  onNew: () => void;
  /** Start a fresh chat with this agent, staying in the column's flow. */
  onNewChat?: (id: string) => void;
  /** Request deleting a created agent (caller owns confirmation dialog). */
  onDelete?: (agent: AgentRowModel) => void;
  /** Subset of agent ids that live in the registry and can be deleted. */
  deletableIds?: ReadonlySet<string>;
}) {
  const asking = useAsking();
  const unread = useSessionListStore((state) => state.unread);
  const cols = useAgentMatrix((state) => state.cols);
  const savedOrder = useAgentMatrix((state) => state.order);
  const wideIds = useAgentMatrix((state) => state.wide);
  const setOrder = useAgentMatrix((state) => state.setOrder);

  const ordered = useMemo(() => orderAgents(agents, savedOrder), [agents, savedOrder]);
  const orderedIds = useMemo(() => ordered.map((agent) => agent.id), [ordered]);

  const PAGE_SIZE = 5;
  const [page, setPage] = useState(0);
  const totalPages = Math.max(1, Math.ceil(ordered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const visibleAgents = useMemo(
    () => ordered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE),
    [ordered, safePage],
  );
  const [modalAgentId, setModalAgentId] = useState<string | null>(null);
  const modalAgent = modalAgentId ? ordered.find((a) => a.id === modalAgentId) ?? null : null;

  const [pickedId, setPickedId] = useState<string | null>(null);
  const [restoreOrder, setRestoreOrder] = useState<string[] | null>(null);
  const [announce, setAnnounce] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; after: boolean } | null>(null);

  const place = pickedId ?? dragId;

  const positionWord = (id: string) => {
    const at = orderedIds.indexOf(id);
    return at === -1 ? "" : ` Position ${at + 1} of ${orderedIds.length}.`;
  };

  const onGripKeyDown = (event: KeyboardEvent, agent: AgentRowModel) => {
    const key = event.key;
    if (key === " " || key === "Enter") {
      event.preventDefault();
      if (pickedId === agent.id) {
        setPickedId(null);
        setRestoreOrder(null);
        setAnnounce(`${agent.name} dropped.${positionWord(agent.id)}`);
      } else {
        setRestoreOrder(orderedIds);
        setPickedId(agent.id);
        setAnnounce(
          `${agent.name} picked up. Arrow keys move it, Space drops it, Escape puts it back.`,
        );
      }
      return;
    }
    if (key === "Escape" && pickedId === agent.id) {
      event.preventDefault();
      if (restoreOrder) setOrder(restoreOrder);
      setPickedId(null);
      setRestoreOrder(null);
      setAnnounce(`${agent.name} put back.`);
      return;
    }
    if (pickedId !== agent.id) return;
    /* one column: up and down walk the list the way left and right walk a row */
    const listKey = key === "ArrowUp" ? "ArrowLeft" : key === "ArrowDown" ? "ArrowRight" : key;
    const next = moveByKey(orderedIds, agent.id, listKey, 3);
    if (next) {
      event.preventDefault();
      setOrder(next);
      /* position is read from the new order, not the render before it */
      const at = next.indexOf(agent.id);
      setAnnounce(`${agent.name} moved to position ${at + 1} of ${next.length}.`);
    }
  };

  const onGripBlur = () => {
    /* leaving the grip by Tab drops the tile where it is */
    if (pickedId) {
      setPickedId(null);
      setRestoreOrder(null);
    }
  };

  if (agents.length === 0 && groups.length === 0) {
    return (
      <button type="button" onClick={onNew} className={`si-first-mate ${FOCUS}`}>
        <span className="si-mate-key" aria-hidden>
          <Plus className="size-4" strokeWidth={1.8} />
        </span>
        <span>
          <b>Make your first agent</b>
          <small>Name, face, and role</small>
        </span>
      </button>
    );
  }

  return (
    <div className="si-matrix">
      {/* the list drags directly and the keyboard pickup works with no
          mode to switch: the keys live at the row's far edge and show
          themselves on hover or focus */}
      <div className="si-team-bar">
        <span className="si-team-title">
          Your agents <b>{agents.length}</b>
        </span>
        {totalPages > 1 && (
          <div className="flex items-center gap-1" aria-label="Agent pages">
            <button
              type="button"
              disabled={safePage <= 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              aria-label="Previous agents page"
              className="flex size-5 items-center justify-center rounded border border-border/70 text-[11px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-35"
            >
              ‹
            </button>
            <span className="min-w-[28px] text-center text-[10px] tabular-nums text-muted-foreground">
              {safePage + 1}/{totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              aria-label="Next agents page"
              className="flex size-5 items-center justify-center rounded border border-border/70 text-[11px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-35"
            >
              ›
            </button>
          </div>
        )}
      </div>

      <ul
        aria-label="Agents"
        className="si-team si-team-single"
        style={{ gridTemplateColumns: "minmax(0, 1fr)" }}
      >
        {visibleAgents.map((agent) => {
          const own = rows.filter((row) => row.agentId === agent.id);
          const waiting = own.some((row) => asking.has(row.id) || row.status === "waiting");
          const running = own.some((row) => isLiveWorking(row, live, Date.now()));
          const presence: AgentPresence = waiting ? "attention" : running ? "running" : agent.presence;
          const fresh = own.filter((row) => unread[row.id]).length;
          const sub = waiting
            ? "Waiting"
            : running
              ? "Working"
              : fresh
                ? `${fresh} unread`
                : own.length > 0
                  ? `${own.length}`
                  : "";
          const isWide = wideIds.includes(agent.id);
          const isPlace = place === agent.id;
          const dropEdge =
            dropAt?.id === agent.id && dragId && dragId !== agent.id
              ? dropAt.after
                ? "after"
                : "before"
              : undefined;
          return (
            <motion.li
              key={agent.id}
              layout
              transition={{ type: "spring", stiffness: 460, damping: 34, mass: 0.72 }}
              style={isWide ? { gridColumn: "span 2" } : undefined}
              className={`si-tile-wrap${dragId === agent.id ? " is-dragging" : ""}`}
              draggable
              onDragStart={(event) => {
                const de = event as unknown as React.DragEvent<HTMLLIElement>;
                setDragId(agent.id);
                if (de.dataTransfer) {
                  de.dataTransfer.effectAllowed = "move";
                  try {
                    de.dataTransfer.setData("text/plain", agent.id);
                  } catch {
                    /* the drag still works from state */
                  }
                }
              }}
              onDragOver={(event) => {
                if (!dragId || dragId === agent.id) return;
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                const after = event.clientX > rect.left + rect.width / 2;
                setDropAt((prev) =>
                  prev?.id === agent.id && prev.after === after ? prev : { id: agent.id, after },
                );
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (!dragId || dragId === agent.id) return;
                const ids = [...orderedIds];
                ids.splice(ids.indexOf(dragId), 1);
                let at = ids.indexOf(agent.id);
                if (dropAt?.id === agent.id && dropAt.after) at += 1;
                ids.splice(at, 0, dragId);
                setOrder(ids);
                setAnnounce(`${agent.name} moved.${positionWord(dragId)}`);
                setDragId(null);
                setDropAt(null);
              }}
              onDragEnd={() => {
                setDragId(null);
                setDropAt(null);
              }}
            >
              <button
                type="button"
                data-agent-nav-row={agent.id}
                aria-current={openAgentId === agent.id ? "true" : undefined}
                title={agent.subtitle ? `${agent.name}: ${agent.subtitle}` : agent.name}
                aria-label={`${agent.name}${sub ? `, ${sub}` : ""}. Show chats with ${agent.name}`}
                onClick={() => setModalAgentId(agent.id)}
                className={`si-mate si-mate-row${isPlace ? " is-picked" : ""} ${FOCUS}`}
                data-drop={dropEdge}
              >
                <span className="si-mate-face">
                  <AgentAvatar
                    size={28}
                    shape={agent.shape}
                    colour={agent.colour}
                    face={agent.face}
                    status={presence === "idle" ? undefined : presence}
                    seed={agent.id}
                    gaze="track"
                    statusRingClassName="ring-sidebar"
                  />
                </span>
                <span className="si-mate-name">{agent.name}</span>
                {sub ? (
                  <span className="si-mate-badge" data-state={waiting ? "waiting" : running ? "working" : undefined}>
                    {sub}
                  </span>
                ) : null}
              </button>
              <>
                  <button
                    type="button"
                    aria-label={`Move ${agent.name}`}
                    aria-pressed={pickedId === agent.id}
                    title="Drag, or click to pick up and move with arrows"
                    onClick={() => {
                      if (pickedId === agent.id) {
                        setPickedId(null);
                        setRestoreOrder(null);
                      } else {
                        setRestoreOrder(orderedIds);
                        setPickedId(agent.id);
                      }
                    }}
                    onKeyDown={(event) => onGripKeyDown(event, agent)}
                    onBlur={onGripBlur}
                    className={`si-tile-grip ${FOCUS}`}
                  >
                    <GripVertical className="size-3.5" strokeWidth={1.9} aria-hidden />
                  </button>
                </>
              {onNewChat && (
                <button
                  type="button"
                  aria-label={`New chat with ${agent.name}`}
                  title={`New chat with ${agent.name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onNewChat(agent.id);
                  }}
                  className={`si-tile-new ${FOCUS}`}
                >
                  <Plus className="size-3.5" strokeWidth={2} aria-hidden />
                </button>
              )}
            </motion.li>
          );
        })}
        <li>
          <button type="button" aria-label="New agent" onClick={onNew} className={`si-mate ${FOCUS}`}>
            <span className="si-mate-key" aria-hidden>
              <Plus className="size-3.5" strokeWidth={1.9} aria-hidden />
            </span>
            <span className="si-mate-name">New agent</span>
          </button>
        </li>
      </ul>

      <span aria-live="polite" className="sr-only">
        {announce}
      </span>

      {groups.length > 0 && (
        <ul aria-label="Agent groups" className="si-team-groups">
          {groups.map((group) => (
            <li key={group.id}>
              <button
                type="button"
                data-agent-group-row={group.id}
                aria-current={openGroupId === group.id ? "true" : undefined}
                title={group.name}
                onClick={() => onOpenGroup(group.id)}
                className={`si-group-row ${FOCUS}`}
              >
                <span className="si-mate-key" aria-hidden>
                  <Users className="size-4.5" strokeWidth={1.7} />
                </span>
                <span className="si-mate-name">{group.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {modalAgent && (
        <AgentChatHistoryModal
          agent={modalAgent}
          chats={rows
            .filter((row) => row.agentId === modalAgent.id)
            .map((row) => ({
              id: row.id,
              agentId: row.agentId,
              title: row.title,
              updatedAt: row.updatedAt,
              createdAt: row.createdAt,
              status: row.status,
              messageCount: row.messageCount ?? 0,
            }))}
          onClose={() => setModalAgentId(null)}
          onPickChat={(chatId) => {
            setModalAgentId(null);
            openSessionById(chatId);
          }}
          onNewChat={(agentId) => {
            if (onNewChat) onNewChat(agentId);
            else onOpen(agentId);
          }}
          onOpenAgentPage={(agentId) => onOpen(agentId)}
        />
      )}
    </div>
  );
}

/* ——— one agent's chats, in the column ——— */

/**
 * The drill: picking an agent shows ITS chats here, newest first — exactly
 * the sub-page the matrix promises. "Open agent page" goes to the full room
 * (its papers, knowledge, settings); New chat starts a fresh one with it.
 */
export function AgentChats({
  agent,
  rows,
  live,
  actions,
  activeId,
  onOpen,
  onBack,
  onNewChat,
  onOpenPage,
}: {
  agent: AgentRowModel;
  rows: readonly SidebarSessionRow[];
  live: ReadonlyMap<string, OsSessionSummary>;
  actions?: SessionRowActionsState;
  activeId: string | null;
  onOpen: (id: string) => void;
  onBack: () => void;
  onNewChat: () => void;
  onOpenPage: () => void;
}) {
  const asking = useAsking();
  const unread = useSessionListStore((state) => state.unread);
  const renames = useSessionListStore((state) => state.renames);
  const { who } = useCast();
  const own = [...rows]
    .filter((row) => row.agentId === agent.id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return (
    <section aria-label={`Chats with ${agent.name}`} className="si-agent-chats">
      <div className="si-drill-head">
        <button type="button" onClick={onBack} className={`si-drill-back ${FOCUS}`}>
          <ArrowLeft className="size-4" strokeWidth={1.8} aria-hidden />
          All agents
        </button>
        <button type="button" onClick={onOpenPage} className={`si-drill-page ${FOCUS}`}>
          Open agent page
          <ArrowUpRight className="size-3.5" strokeWidth={1.8} aria-hidden />
        </button>
      </div>
      <div className="si-drill-who">
        <AgentAvatar
          size={40}
          shape={agent.shape}
          colour={agent.colour}
          face={agent.face}
          status={agent.presence === "idle" ? undefined : agent.presence}
          seed={agent.id}
          gaze="track"
          statusRingClassName="ring-sidebar"
        />
        <span className="min-w-0 flex-1">
          <b>{agent.name}</b>
          <small>
            {agent.subtitle ||
              `${own.length} ${own.length === 1 ? "chat" : "chats"}`}
          </small>
        </span>
        <button
          type="button"
          onClick={onNewChat}
          aria-label={`New chat with ${agent.name}`}
          className={`si-drill-new ${FOCUS}`}
        >
          <Plus className="size-4" strokeWidth={1.9} aria-hidden />
          New chat
        </button>
      </div>

      {own.length === 0 ? (
        <div className="si-drill-none">
          <p>No chats with {agent.name} yet.</p>
          <button type="button" onClick={onNewChat} className={`si-drill-start ${FOCUS}`}>
            Start the first one
          </button>
        </div>
      ) : (
        <ul className="si-drill-list">
          {own.map((row) => {
            const title = renames[row.id] ?? row.title;
            const person = who(row.agentId);
            const busy = isLiveWorking(row, live, Date.now());
            const waits = asking.has(row.id) || (busy && row.status === "waiting");
            const second = waits ? "Waiting for you" : busy ? "Working" : "";
            const editing = actions?.editingId === row.id;
            return (
              <li key={row.id} className="group/row relative min-w-0 overflow-hidden">
                {actions && editing ? (
                  <input
                    type="text"
                    autoFocus
                    value={actions.draftTitle}
                    onChange={(event) => actions.setDraftTitle(event.target.value)}
                    onBlur={() => actions.commitRename(row.id, title)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") actions.commitRename(row.id, title);
                      if (event.key === "Escape") {
                        event.stopPropagation();
                        actions.cancelRename();
                      }
                    }}
                    aria-label="Rename chat"
                    className="si-chat-rename"
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      aria-current={activeId === row.id ? "true" : undefined}
                      title={title}
                      onClick={() => onOpen(row.id)}
                      className={`si-chat ${FOCUS}`}
                    >
                      <Face person={person} size={30} />
                      <span className="min-w-0 flex-1">
                        <b data-unread={unread[row.id] || undefined}>
                          <span>{title}</span>
                          {unread[row.id] && <i role="img" aria-label="Unread" />}
                        </b>
                        {second ? <small data-state={waits ? "waiting" : busy ? "working" : undefined}>{second}</small> : null}
                      </span>
                      <time>{compactTimeAgo(row.updatedAt)}</time>
                    </button>
                    {actions && (
                      <SessionRowActions
                        sessionId={row.id}
                        title={title}
                        starred={actions.isStarred(row.id, row.starred)}
                        actions={actions}
                        onDelete={() => actions.removeSession(row.id)}
                      />
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ——— the work ——— */

export type ChatGroupId = "waiting" | "working" | "pinned" | "today" | "yesterday" | "earlier";

export const GROUP_NAME: Record<ChatGroupId, string> = {
  waiting: "Waiting for you",
  working: "Working",
  pinned: "Pinned",
  today: "Today",
  yesterday: "Yesterday",
  earlier: "Earlier",
};

/** Settled chats shown before "All chats" takes over. Live ones always show. */
export const SETTLED_CAP = 12;

/** Each chat in exactly one group, the most pressing one it belongs to. */
export function groupChats(
  rows: readonly SidebarSessionRow[],
  know: {
    live?: ReadonlyMap<string, OsSessionSummary>;
    asking: ReadonlySet<string>;
    isPinned: (row: SidebarSessionRow) => boolean;
    now: number;
  },
): Array<{ id: ChatGroupId; rows: SidebarSessionRow[] }> {
  const midnight = new Date(know.now);
  midnight.setHours(0, 0, 0, 0);
  const today = midnight.getTime();
  midnight.setDate(midnight.getDate() - 1);
  const yesterday = midnight.getTime();
  const groups: Record<ChatGroupId, SidebarSessionRow[]> = { waiting: [], working: [], pinned: [], today: [], yesterday: [], earlier: [] };
  let settled = 0;
  for (const row of [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    const busy = isLiveWorking(row, know.live, know.now);
    if (know.asking.has(row.id) || (busy && row.status === "waiting")) groups.waiting.push(row);
    else if (busy) groups.working.push(row);
    else if (know.isPinned(row)) groups.pinned.push(row);
    else if (settled < SETTLED_CAP) {
      settled += 1;
      const at = Date.parse(row.updatedAt);
      groups[at >= today ? "today" : at >= yesterday ? "yesterday" : "earlier"].push(row);
    }
  }
  return (Object.keys(groups) as ChatGroupId[]).filter((id) => groups[id].length > 0).map((id) => ({ id, rows: groups[id] }));
}

/** Chats with a question parked on you. A task record says "running" while its
 *  question waits, so the questions are asked directly. */
function useAsking(): ReadonlySet<string> {
  const items = useWaitingStore((state) => state.items);
  return useMemo(() => new Set(Object.values(items).flatMap((item) => (item.taskId ? [item.taskId] : []))), [items]);
}

/** What each chat is on right now, in its own step's words. */
function useDoing(): ReadonlyMap<string, string> {
  const runs = useWork((state) => state.runs);
  return useMemo(() => {
    const doing = new Map<string, string>();
    for (const run of Object.values(runs)) {
      const step = run.status === "running" ? run.steps[run.steps.length - 1] : undefined;
      if (step?.state === "running") doing.set(run.id, step.title);
    }
    return doing;
  }, [runs]);
}

function useTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), active ? 1000 : 60_000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export function Chats({
  rows,
  live,
  actions,
  activeId,
  onOpen,
  onAll,
  still,
}: {
  rows: readonly SidebarSessionRow[];
  live: ReadonlyMap<string, OsSessionSummary>;
  actions: SessionRowActionsState;
  activeId: string | null;
  onOpen: (id: string) => void;
  onAll: () => void;
  still: boolean;
}) {
  const asking = useAsking();
  const doing = useDoing();
  const notices = useNotices((state) => state.notices);
  const unread = useSessionListStore((state) => state.unread);
  const renames = useSessionListStore((state) => state.renames);
  const { who } = useCast();
  const now = useTick(rows.some((row) => isLiveWorking(row, live, Date.now())));
  const groups = groupChats(rows, { live, asking, isPinned: (row) => actions.isStarred(row.id, row.starred), now });
  /* rows glide only when their order changes, not on every tick */
  const order = groups.map((group) => `${group.id}:${group.rows.map((row) => row.id).join()}`).join("|");

  if (groups.length === 0) {
    return <p className="si-chats-none">Your chats will be listed here.</p>;
  }
  return (
    <LayoutGroup id="column-chats">
      {groups.map((group) => (
        <motion.section layout={still ? false : "position"} layoutDependency={order} transition={SPRING.move} key={group.id} aria-label={GROUP_NAME[group.id]} data-group={group.id} className="si-chat-group">
          <h2>
            {GROUP_NAME[group.id]}
            <span className="si-chat-count" aria-hidden>
              {group.rows.length}
            </span>
          </h2>
          <ul>
            {group.rows.map((row) => {
              const title = renames[row.id] ?? row.title;
              const person = who(row.agentId);
              const isLive = group.id === "waiting" || group.id === "working";
              const asks = notices.find((notice) => notice.kind === "needs" && notice.taskId === row.id);
              const second =
                group.id === "waiting"
                  ? (asks?.body ?? "Has a question for you")
                  : group.id === "working"
                    ? (doing.get(row.id) ?? person.name)
                    : "";
              return (
                <motion.li
                  key={row.id}
                  layoutId={still ? undefined : `chat-${row.id}`}
                  layout={still ? false : "position"}
                  layoutDependency={order}
                  transition={SPRING.move}
                  className="group/row relative min-w-0 overflow-hidden"
                >
                  {actions.editingId === row.id ? (
                    <input
                      type="text"
                      autoFocus
                      value={actions.draftTitle}
                      onChange={(event) => actions.setDraftTitle(event.target.value)}
                      onBlur={() => actions.commitRename(row.id, title)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") actions.commitRename(row.id, title);
                        if (event.key === "Escape") {
                          event.stopPropagation();
                          actions.cancelRename();
                        }
                      }}
                      aria-label="Rename chat"
                      className="si-chat-rename"
                    />
                  ) : (
                    <>
                      <button
                        type="button"
                        aria-current={activeId === row.id ? "true" : undefined}
                        title={title}
                        onClick={() => onOpen(row.id)}
                        className={`si-chat ${FOCUS}`}
                        data-compact={isLive ? undefined : "true"}
                        style={{ "--node": avatarColour(person.colour).hex } as CSSProperties}
                      >
                        {isLive ? (
                          <span className="si-chat-node" aria-hidden>
                            <Face person={person} size={24} />
                          </span>
                        ) : null}
                        <span className="min-w-0 flex-1">
                          <b data-unread={unread[row.id] || undefined}>
                            <span>{title}</span>
                            {unread[row.id] && <i role="img" aria-label="Unread" />}
                          </b>
                          {second ? <small key={second}>{second}</small> : null}
                        </span>
                        <time>{group.id === "working" ? elapsedLabel(row.startedAt || row.updatedAt, now) : group.id === "waiting" ? null : compactTimeAgo(row.updatedAt, now)}</time>
                      </button>
                      <SessionRowActions
                        sessionId={row.id}
                        title={title}
                        starred={actions.isStarred(row.id, row.starred)}
                        actions={actions}
                        onDelete={() => actions.removeSession(row.id)}
                      />
                    </>
                  )}
                </motion.li>
              );
            })}
          </ul>
        </motion.section>
      ))}
      <button type="button" onClick={onAll} className={`si-chats-all ${FOCUS}`}>
        All chats
      </button>
    </LayoutGroup>
  );
}

/* ——— the places ——— */

export interface Place {
  id: string;
  label: string;
  icon: ElementType;
  active: boolean;
  /** How many are at work there. Never a total. */
  busy?: number;
  onClick: () => void;
}

/** The foot of the column. `more` is the last tab and opens the rest. */
export function Tabs({ places, more }: { places: readonly Place[]; more: ReactNode }) {
  const reduced = useAppReducedMotion();
  return (
    <LayoutGroup id="si-tabs-dock">
      <nav aria-label="Places" className="si-tabs">
        {places.map((place) => {
          const Icon = place.icon;
          return (
            <button
              key={place.id}
              type="button"
              aria-current={place.active ? "page" : undefined}
              aria-label={place.busy ? `${place.label}, ${place.busy} working` : undefined}
              data-glide
              data-busy={place.busy ? true : undefined}
              onClick={place.onClick}
              className={`si-tab ${FOCUS}`}
            >
              {place.active && (
                <motion.span
                  layoutId="si-tab-glide"
                  transition={reduced ? { duration: 0 } : SPRING_RAIL}
                  className="si-tab-glide"
                  aria-hidden
                />
              )}
              <PlaceGlyph id={place.id} fallback={<Icon className="relative z-10 size-[18px] shrink-0" strokeWidth={1.6} aria-hidden />} />
              <span className="relative z-10">{place.label}</span>
            </button>
          );
        })}
        {more}
      </nav>
    </LayoutGroup>
  );
}
