"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "@/lib/orbit-toast";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Keyboard, Plus, Search, Settings, UserRound } from '@/components/ui/icons';
import { GOTO_KEYS, navIcon } from "@/lib/nav";
import { taskToSessionSummary } from "@/lib/api/os-bridge";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { SoftRadar } from "@/components/loaders/soft-radar";
import { useWindowStore } from "@/lib/stores/window-store";
import { useWorkRuns } from "@/lib/work-record";
import { useChatHistoryStore } from "@/lib/stores/chat-history-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import { useBootData } from "@/lib/stores/os-boot-store";
import { AgentAvatar } from "@/components/os/modules/agents/agent-avatar";
import {
  agentToRow,
  mergeAgentRows,
  teammateToRow,
  type AgentRowModel,
} from "@/components/os/modules/agents/agent-sidebar-row";
import { useAgentsView } from "@/components/os/modules/agents/agents-view-store";
import { useTeammates } from "@/components/os/modules/agents/teammates";
import { useReducedMotionPreference } from "@/hooks/use-foundry";
import { useSettings } from "../modules/settings/use-settings";
import { SelfImpulseMark } from "./os-brand";
import { ThemePicker } from "./theme-picker";
import { ModuleLauncher } from "./module-launcher";
import { AgentChats, Chats, Tabs, Team, type Place } from "./column";
import { ARCHIVED_SESSIONS_KEY, useSessionRowActions } from "./chat-row-actions";
import { NoticesPopover } from "./notices";
import { mergeSidebarSessions, type SidebarSessionRow } from "./session-rows";
import { WORKSPACE_IDENTITY } from "./workspaces/definitions";
import { FALLBACK_WORKSPACE, type WorkspaceState } from "./workspaces/use-workspace";
import { cn } from "@/lib/utils";
import { keyLabel } from "@/lib/platform-keys";
import type { ModuleId, OsSessionSummary } from "@/lib/types/selfimpulse";
import "./sidebar-reveal.css";
import { shortcutLabel } from "@/lib/shortcut-label";
import { toggleSidebarViewed } from "@/lib/motion/sidebar-view";

/* ============================================================================
   SELFIMPULSE — App sidebar (the ONE nav)
   The workspace's only navigation surface: the icon rail and the labeled
   navigator are two states of this single component, never two panels on
   screen at once. Expanded (208-416px, 320 default, ≤32% viewport, 12px
   magnetic snap): workspace identity, search, the module registry in
   collapsible sections, the agent-first navigator, and honest footer.
   Collapsed (⌘B): the 56px icon column the old rail used to be — same
   registry, same badges, tooltips instead of labels.

   The agent-first navigator has two levels. Level 0 is the default list:
   the New agent action first, then every agent (manifest + live registry)
   with its avatar, live state (running count, latest activity) and unread
   aggregate, its live working sessions nested underneath, then the groups
   from the agent-group store. Selecting an agent drills into level 1: the
   same region lists THAT agent's chats only, newest first, with a back
   arrow, a "New chat with <agent>" action and an "All chats" escape at the
   bottom. Escape or the back arrow returns to level 0 and restores focus to
   the agent row. Global search (⌘K) is untouched by the drill.

   The selection language (one state, everywhere): the active row wears a
   quiet accent surface, a 2px accent marker on its leading edge and medium
   weight; hover is a neutral wash only, never the active surface. Live
   states are the brightest ink (--live). Badges only ever carry a count
   that demands action (running work, unread, approvals) - never a total.

   The column is zoned top to bottom: header (the mark and search), primary
   (the dock of places, then New session), the dynamic sections (agents,
   working, recent) and one footer row (the account menu, which holds the
   profile, settings and shortcuts, and collapse). The agents can be drawn as
   a straight list or as tiles; the choice is kept.

   Primary navigation law: a nav click shows ONE clean page — it leaves the
   panes floor first (setWindowsMode(false)) so selecting never opens
   another mini-pane into the pile. Panes mode stays an explicit toggle.
   ========================================================================= */

/* ——— the width law (sidebar-width math) ———
   default 320 = one session title per line · min 208 = below this rows
   truncate to nothing · max 416 = above this the panel stops reading as a
   rail · cap 32% of the viewport = the panel may never own a third of the
   screen · the 12px magnetic snap makes "put it back how it was" cost no
   precision (snap first, then clamp, so it can never pull out of range). */
const SIDEBAR_WIDTH = 264;
const SIDEBAR_MIN_WIDTH = 248;
const SIDEBAR_MAX_WIDTH = 320;
const SIDEBAR_MAX_RATIO = 0.27;
const SIDEBAR_WIDTH_SNAP = 8;
/** The rail's compact width (the sidebar's collapsed state). */
const RAIL_WIDTH = 64;
/** Width persistence — a NEW key owned by this file (frozen stores untouched). */
const SIDEBAR_WIDTH_KEY = "selfimpulse:sidebar-width:v3";
/** Collapse persistence: the rail choice is remembered per profile, with the
 *  same guarded localStorage posture as the width. */
const SIDEBAR_COLLAPSED_KEY = "selfimpulse:sidebar-collapsed:v1";

function maxSidebarWidth(viewportWidth: number): number {
  const ratioCap = Math.floor(viewportWidth * SIDEBAR_MAX_RATIO);
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, ratioCap));
}

function clampSidebarWidth(width: number, viewportWidth: number): number {
  const snapped =
    Math.abs(width - SIDEBAR_WIDTH) <= SIDEBAR_WIDTH_SNAP ? SIDEBAR_WIDTH : width;
  return Math.round(
    Math.min(Math.max(snapped, SIDEBAR_MIN_WIDTH), maxSidebarWidth(viewportWidth)),
  );
}

/**
 * Live task overrides from the bridge event stream: full task snapshots
 * (and bare status flips) as turns start/stop, so the sidebar's Working
 * section reflects right-now truth instead of the boot snapshot. Keyed by
 * session id; merged last in mergeSidebarSessions.
 */
/**
 * The override map mirrors live events, not history: it is capped so a
 * long-lived window cannot grow it forever. When the cap is crossed the
 * least-recently-updated rows are evicted first (Map keeps insertion order,
 * but an old row can still be updated, so eviction reads updatedAt).
 */
const MAX_LIVE_OVERRIDES = 500;

function pruneOverrides(map: Map<string, OsSessionSummary>): void {
  while (map.size > MAX_LIVE_OVERRIDES) {
    let oldestId: string | null = null;
    let oldestAt = "";
    for (const [id, row] of map) {
      if (oldestId === null || row.updatedAt < oldestAt) {
        oldestId = id;
        oldestAt = row.updatedAt;
      }
    }
    if (oldestId === null) return;
    map.delete(oldestId);
  }
}

export function useLiveTaskOverrides(): ReadonlyMap<string, OsSessionSummary> {
  const [overrides, setOverrides] = useState<ReadonlyMap<string, OsSessionSummary>>(new Map());
  useEffect(() => {
    const api = window.selfimpulse;
    if (!api?.onTaskEvent) return;
    return api.onTaskEvent((event) => {
      /* a deleted session never comes back from a late event: stopping it
         (the delete's first step) publishes a settled status, and the task
         delete publishes more - every one of them would resurrect the row */
      const eventTaskId =
        event.type === "task" ? event.task?.id : event.type === "status" ? event.taskId : undefined;
      if (eventTaskId && useSessionListStore.getState().deleted[eventTaskId]) return;
      if (event.type === "task" && event.task) {
        const summary = taskToSessionSummary(event.task);
        setOverrides((prev) => {
          if (prev.get(summary.id)?.updatedAt === summary.updatedAt) return prev;
          const next = new Map(prev);
          next.set(summary.id, summary);
          pruneOverrides(next);
          return next;
        });
      } else if (event.type === "status") {
        setOverrides((prev) => {
          const cur = prev.get(event.taskId);
          if (!cur) return prev;
          const status =
            event.status === "running"
              ? "running"
              : event.status === "waiting"
                ? "waiting"
                : event.status === "paused"
                  ? "sleeping"
                : event.status === "done"
                  ? "done"
                  : event.status === "error"
                    ? "error"
                    : cur.status;
          if (status === cur.status) return prev;
          const next = new Map(prev);
          next.set(event.taskId, { ...cur, status });
          return next;
        });
      }
    });
  }, []);
  return overrides;
}


/** The glyph a quick-action row wears: the module's own icon, or the shell action's. */
export function AppSidebar({
  inSheet = false,
  workspace = FALLBACK_WORKSPACE,
}: {
  inSheet?: boolean;
  /** The shell-resolved workspace; the personal fallback stands outside it. */
  workspace?: WorkspaceState;
}) {
  const activeModule = useSelfImpulse((s) => s.activeModule);
  const setModule = useSelfImpulse((s) => s.setModule);
  /* a chat started just now has no session id yet; its task speaks for it */
  const activeSessionId = useSelfImpulse((s) => s.activeSessionId ?? s.activeTask?.id ?? null);
  const openSession = useSelfImpulse((s) => s.openSession);
  const setSearchOpen = useSelfImpulse((s) => s.setSearchOpen);
  const requestNewSession = useSelfImpulse((s) => s.requestNewSession);
  const railExpanded = useSelfImpulse((s) => s.railExpanded);
  const setRailExpanded = useSelfImpulse((s) => s.setRailExpanded);
  const setShortcutsOpen = useSelfImpulse((s) => s.setShortcutsOpen);
  const data = useBootData();
  const liveOverrides = useLiveTaskOverrides();
  const sessionActions = useSessionRowActions();
  const reducedMotion = useReducedMotionPreference();
  const persistedSessions = useChatHistoryStore((s) => s.sessions);
  const setAgentsCreateOpen = useSelfImpulse((s) => s.setAgentsCreateOpen);
  const groups = useAgentsView((s) => s.groups);
  const activeGroupId = useAgentsView((s) => s.activeGroupId);
  /* the live coworker registry beside the manifest roster */
  const registryRefreshKey = useRegistryRefreshKey();
  const [localRefresh, setLocalRefresh] = useState(0);
  const { teammates } = useTeammates(registryRefreshKey + localRefresh);
  const [deleteTarget, setDeleteTarget] = useState<AgentRowModel | null>(null);
  const [deletingAgent, setDeletingAgent] = useState(false);
  const [drilledAgentId, setDrilledAgentId] = useState<string | null>(null);

  const deletableAgentIds = useMemo(
    () => new Set(teammates.filter((t) => !t.isPrimary).map((t) => t.id)),
    [teammates],
  );

  const confirmDeleteAgent = useCallback(async () => {
    if (!deleteTarget || deletingAgent) return;
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    const del = (api?.teammate as { delete?: (input: { id: string }) => Promise<unknown> } | undefined)?.delete;
    if (!del) {
      toast.error("Deleting agents is unavailable in this build.");
      setDeleteTarget(null);
      return;
    }
    setDeletingAgent(true);
    try {
      await del({ id: deleteTarget.id });
      toast.success(`Deleted ${deleteTarget.name}`);
      if (drilledAgentId === deleteTarget.id) setDrilledAgentId(null);
      if (useSelfImpulse.getState().activeAgentId === deleteTarget.id) {
        useSelfImpulse.getState().setActiveAgentId(null);
      }
      setDeleteTarget(null);
      setLocalRefresh((v) => v + 1);
    } catch (err) {
      toast.error("Could not delete agent", {
        description: err instanceof Error ? err.message : "Delete failed",
      });
    } finally {
      setDeletingAgent(false);
    }
  }, [deleteTarget, deletingAgent, drilledAgentId]);

  /* One clean page per selection (the navigation law). */
  const navigate = useCallback(
    (id: ModuleId) => {
      useWindowStore.getState().setWindowsMode(false);
      setModule(id);
    },
    [setModule],
  );
  const openRecent = useCallback(
    (id: string) => {
      useWindowStore.getState().setWindowsMode(false);
      /* opening a session reads it — its unread flag clears on the way in */
      useSessionListStore.getState().toggleUnread(id, false);
      openSession(id);
    },
    [openSession],
  );
  /* New session obeys the same one-clean-page law as every nav click:
     leaving the panes floor first, or the request lands in a room the
     panes floor is still covering. */
  const newSession = useCallback(() => {
    useWindowStore.getState().setWindowsMode(false);
    requestNewSession();
  }, [requestNewSession]);

  /* New agent: the creation flow lives in the agents module, opened in
     create mode (the same store flag the module reads). */
  const newAgent = useCallback(() => {
    setAgentsCreateOpen(true);
    navigate("agents");
  }, [setAgentsCreateOpen, navigate]);

  /* A group row opens the group's own page in the agents module. */
  const openGroup = useCallback(
    (id: string) => {
      useWindowStore.getState().setWindowsMode(false);
      useSelfImpulse.getState().setActiveAgentId(null);
      useAgentsView.getState().setActiveGroupId(id);
      setModule("agents");
    },
    [setModule],
  );

  /* ——— G-prefix module jump (SelfImpulse keyboard law) ——— */
  useEffect(() => {
    if (inSheet) return;
    let armed = false;
    let disarmTimer: ReturnType<typeof setTimeout> | undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;
      if (!armed) {
        if (e.key.toLowerCase() === "g") {
          armed = true;
          clearTimeout(disarmTimer);
          disarmTimer = setTimeout(() => (armed = false), 1400);
        }
        return;
      }
      const next = GOTO_KEYS[e.key.toLowerCase()];
      armed = false;
      clearTimeout(disarmTimer);
      if (next) {
        e.preventDefault();
        navigate(next);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      clearTimeout(disarmTimer);
    };
  }, [navigate, inSheet]);

  /* ——— the drag-resizable width (desktop, expanded) ———
     Storage is optional everywhere else in the workspace (private mode, a
     locked profile), so the read and the write are guarded here too. */
  const [width, setWidth] = useState(() => {
    let raw = Number.NaN;
    try {
      raw = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    } catch {
      /* storage unavailable — the default width stands */
    }
    return clampSidebarWidth(
      Number.isFinite(raw) && raw > 0 ? raw : SIDEBAR_WIDTH,
      window.innerWidth,
    );
  });
  const [dragging, setDragging] = useState(false);

  const persistWidth = useCallback((w: number) => {
    setWidth(w);
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(w));
    } catch {
      /* the width still applies for this session */
    }
  }, []);

  /* a viewport change re-clamps what the viewport now allows. Resize fires
     many times per drag; each setWidth re-renders the whole sidebar, so the
     events coalesce into one update per frame (same final width). */
  useEffect(() => {
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        setWidth((w) => clampSidebarWidth(w, window.innerWidth)),
      );
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  /* The collapse choice is remembered per profile: restored once on mount,
     then written back whenever it changes (⌘B is handled by the shell, so
     listening to the store covers it too). Storage is optional elsewhere in
     the workspace, so both sides are guarded like the width. */
  const railRestoredRef = useRef(false);
  useEffect(() => {
    if (inSheet) return;
    try {
      const raw = localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
      if (raw === "1") setRailExpanded(false);
      else if (raw === "0") setRailExpanded(true);
    } catch {
      /* storage unavailable - the session default stands */
    }
  }, [inSheet, setRailExpanded]);
  useEffect(() => {
    if (inSheet) return;
    /* the first run carries the mount value, not a choice: only a change
       after it is a decision worth remembering */
    if (!railRestoredRef.current) {
      railRestoredRef.current = true;
      return;
    }
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, railExpanded ? "0" : "1");
    } catch {
      /* the choice still applies for this session */
    }
  }, [inSheet, railExpanded]);

  /* One merged session list for the whole navigator: the agent rows, the
     Working tray and the fallback Recent list all read the same rows. */
  const mergedSessions = useMemo(
    () => mergeSidebarSessions(data.sessions, persistedSessions, liveOverrides),
    [data.sessions, persistedSessions, liveOverrides],
  );
  /* What the operator removed (or archived) is not a session anymore: one
     filter feeds every list, so a late live override can never paint a
     deleted row back into Working or under its agent. */
  const deletedSessions = useSessionListStore((s) => s.deleted);
  const visibleSessions = useMemo(
    () =>
      mergedSessions.filter(
        (s) =>
          !deletedSessions[s.id] && !sessionActions.archivedIds.includes(s.id),
      ),
    [mergedSessions, deletedSessions, sessionActions.archivedIds],
  );

  /* The agent-first navigator's roster: the manifest agents and the live
     coworker registry, one row each (manifest order first, then registry). */
  const agentRows = useMemo(
    () =>
      mergeAgentRows(
        data.agents.map((agent) => agentToRow(agent)),
        teammates.map((view) => teammateToRow(view)),
      ),
    [data.agents, teammates],
  );
  const knownAgentIds = useMemo(
    () => new Set(agentRows.map((row) => row.id)),
    [agentRows],
  );
  /* whose room is open: an agent's own page, or a chat that belongs to it. That
     agent's row carries the "you are here" mark. */
  const activeAgentId = useSelfImpulse((s) => s.activeAgentId);
  const openAgentId = useMemo(() => {
    if (activeModule === "agents") return activeAgentId;
    if (activeModule !== "session" || !activeSessionId) return null;
    const owner = visibleSessions.find((row) => row.id === activeSessionId)?.agentId;
    return owner && knownAgentIds.has(owner) ? owner : null;
  }, [activeModule, activeAgentId, activeSessionId, visibleSessions, knownAgentIds]);

  /* ——— the matrix drill: an agent's own chats, in this column ———
     Picking a tile stays here and lists that agent's chats; its full page
     (papers, knowledge, settings) is one explicit step away, and the
     compact rail — which has no room to drill — still opens the page. */
  const setDraftAgentId = useSelfImpulse((s) => s.setDraftAgentId);

  const newChatWithAgent = useCallback(
    (id: string) => {
      useWindowStore.getState().setWindowsMode(false);
      setDrilledAgentId(null);
      setDraftAgentId(id);
      requestNewSession();
    },
    [requestNewSession, setDraftAgentId],
  );

  const openAgent = useCallback(
    (id: string) => {
      useAgentsView.getState().setActiveGroupId(null);
      setAgentsCreateOpen(false);
      setDrilledAgentId(null);
      useSelfImpulse.getState().setActiveAgentId(id);
      navigate("agents");
    },
    [navigate, setAgentsCreateOpen],
  );

  /* the drilled agent, when it is still on the roster */
  const drilledAgent =
    drilledAgentId != null
      ? (agentRows.find((row) => row.id === drilledAgentId) ?? null)
      : null;

  const expanded = inSheet || railExpanded;
  const working = useWorkRuns().runs.filter((run) => run.status === "running").length;
  /* four places and the way to the rest: chats and agents are the column itself */
  const place = (id: ModuleId, label: string): Place => ({
    id,
    label,
    icon: navIcon(id),
    active: activeModule === id,
    onClick: () => navigate(id),
  });
  const planned = workspace.definition.quickActions.find((action) => action.module && action.module !== "home");
  const places: Place[] = [
    place("home", "Home"),
    place("desk", "Desk"),
    { ...place("live", "Live"), busy: working },
    ...(planned?.module ? [place(planned.module, planned.label)] : []),
  ];

  return (
    <aside
      aria-label="Workspace"
      data-motion={reducedMotion ? "reduced" : undefined}
      className={cn(
        "si-column relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground",
        /* no border-r on desktop: the inset content pane's own hairline
           is the single seam between the flat sidebar and the pane (the
           resize handle still draws its line on hover/drag/focus) */
        inSheet ? "w-[80vw] max-w-80" : "",
        !inSheet && dragging && "select-none",
      )}
      style={inSheet ? undefined : { width: expanded ? width : RAIL_WIDTH }}
    >
      {expanded ? (
        <>
          <div data-sidebar-zone="header" className="si-column-head">
            <div className="flex items-center gap-1">
              <AccountMenu
                live={working}
                reducedMotion={reducedMotion}
                workspaceName={workspace.displayName}
                onOpen={navigate}
                onShortcuts={() => setShortcutsOpen(true)}
              />
              <NoticesPopover side="bottom" align="start" />
              {!inSheet && (
                <SidebarIconButton label="Fold the sidebar" kbd={keyLabel("⌘B")} onClick={toggleSidebarViewed}>
                  <PanelGlyph />
                </SidebarIconButton>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Search"
                onClick={() => setSearchOpen(true)}
                className="si-find focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
              >
                <Search className="size-4 shrink-0" strokeWidth={1.8} aria-hidden />
                <span>Search</span>
                {!inSheet && <kbd aria-hidden>{shortcutLabel("⌘K")}</kbd>}
              </button>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="New chat"
                    onClick={newSession}
                    className="si-compose focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar"
                  >
                    <Plus className="size-4.5" strokeWidth={2} aria-hidden />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6}>
                  New chat <span className="os-kbd os-kbd-on-primary ml-1.5">{shortcutLabel("⌘⇧O")}</span>
                </TooltipContent>
              </Tooltip>
            </div>
          </div>

          <div data-sidebar-zone="work" className="relative min-h-0 flex-1">
            <div className="si-column-scroll scrollbar-minimal">
              {drilledAgent ? (
                <AgentChats
                  agent={drilledAgent}
                  rows={visibleSessions}
                  live={liveOverrides}
                  actions={sessionActions}
                  activeId={activeModule === "session" ? activeSessionId : null}
                  onOpen={openRecent}
                  onBack={() => setDrilledAgentId(null)}
                  onNewChat={() => newChatWithAgent(drilledAgent.id)}
                  onOpenPage={() => openAgent(drilledAgent.id)}
                />
              ) : (
                <>
              <Team
                agents={agentRows}
                groups={groups}
                rows={visibleSessions}
                live={liveOverrides}
                openAgentId={drilledAgentId ?? openAgentId}
                openGroupId={activeModule === "agents" ? activeGroupId : null}
                onOpen={setDrilledAgentId}
                onOpenGroup={openGroup}
                onNew={newAgent}
                onNewChat={newChatWithAgent}
                onDelete={(agent) => setDeleteTarget(agent)}
                deletableIds={deletableAgentIds}
              />
              <Chats
                rows={visibleSessions}
                live={liveOverrides}
                actions={sessionActions}
                activeId={activeModule === "session" ? activeSessionId : null}
                onOpen={openRecent}
                onAll={() => navigate("sessions")}
                still={reducedMotion}
              />
                </>
              )}
            </div>
          </div>

          <div data-sidebar-zone="places">
            <Tabs
              places={places}
              more={
                <ModuleLauncher
                  side="top"
                  tab
                  activeModule={activeModule}
                  current={!places.some((place) => place.active) && !["session", "sessions", "agents"].includes(activeModule)}
                  onSelect={navigate}
                />
              }
            />
          </div>
        </>
      ) : (
        /* ——— compact: the rail, collapsed into this sidebar ——— */
        <CompactRail
          activeModule={activeModule}
          workspace={workspace}
          onExpand={toggleSidebarViewed}
          onHome={() => navigate("home")}
          onSearch={() => setSearchOpen(true)}
          onNewSession={newSession}
          onSelect={navigate}
          agents={agentRows}
          openAgentId={openAgentId}
          onOpenAgent={openAgent}
        />
      )}

      {!inSheet && expanded && (
        <SidebarResizeHandle
          width={width}
          dragging={dragging}
          onChange={(w) => setWidth(clampSidebarWidth(w, window.innerWidth))}
          onCommit={(w) => persistWidth(clampSidebarWidth(w, window.innerWidth))}
          onReset={() => persistWidth(clampSidebarWidth(SIDEBAR_WIDTH, window.innerWidth))}
          onDragStateChange={setDragging}
        />
      )}
      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deletingAgent) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteTarget?.name ?? "agent"}?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the created agent from your roster. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingAgent}>Cancel</AlertDialogCancel>
            <button
              type="button"
              disabled={deletingAgent}
              onClick={() => void confirmDeleteAgent()}
              className="inline-flex h-9 items-center justify-center rounded-[var(--shape-control)] bg-destructive px-4 text-[length:var(--t-12)] font-semibold text-destructive-foreground transition-opacity duration-150 hover:opacity-90 disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              {deletingAgent ? "Deleting…" : "Delete agent"}
            </button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  );
}

/* ============================================================================
   Compact rail — the sidebar's collapsed state (what the old AppRail was):
   brand → home, the quick launcher, the expand toggle, the icon registry
   with tooltips + badges, and the house dials at the bottom.
   ========================================================================= */

function CompactRail({
  activeModule,
  workspace,
  onExpand,
  onHome,
  onSearch,
  onNewSession,
  onSelect,
  agents,
  openAgentId,
  onOpenAgent,
}: {
  agents: AgentRowModel[];
  openAgentId: string | null;
  onOpenAgent: (id: string) => void;
  activeModule: ModuleId;
  workspace: WorkspaceState;
  onExpand: () => void;
  onHome: () => void;
  onSearch: () => void;
  onNewSession: () => void;
  onSelect: (id: ModuleId) => void;
}) {
  const identity = WORKSPACE_IDENTITY[workspace.engineId];
  /* one key, one grammar: the column's row key turned on its side */
  const key = "si-rail-key focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";
  return (
    <nav aria-label="Company modules" className="si-rail">
      {/* ——— the mark, then the way to every place, to look, and to start ——— */}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={onHome}
            aria-label={`SelfImpulse home, ${workspace.displayName}`}
            className="si-rail-brand focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            <span className="relative flex items-center justify-center">
              <SelfImpulseMark size={22} />
              <span
                aria-hidden
                className={cn(
                  "absolute -right-1 -top-0.5 size-1.5 rounded-full ring-2 ring-sidebar",
                  identity.dot,
                )}
              />
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={10} className="border border-border bg-popover text-popover-foreground shadow-lg">
          SelfImpulse — {workspace.displayName} · Home
        </TooltipContent>
      </Tooltip>
      <ModuleLauncher
        side="right"
        activeModule={activeModule}
        onSelect={onSelect}
      />
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" onClick={onSearch} aria-label="Search sessions" className={key}>
            <Search className="size-[18px]" strokeWidth={1.7} aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={10} className="border border-border bg-popover text-popover-foreground shadow-lg">
          Search sessions <span className="os-kbd ml-1">{keyLabel("⌘K")}</span>
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" onClick={onNewSession} aria-label="New session" className={key}>
            <Plus className="size-[18px]" strokeWidth={1.7} aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={10} className="border border-border bg-popover text-popover-foreground shadow-lg">
          New session
        </TooltipContent>
      </Tooltip>

      <span aria-hidden className="si-rail-divider" />

      {/* ——— the agents stay in reach when the column is folded: a face is
          enough to know who is who ——— */}
      <ul aria-label="Agents" className="si-rail-agents scrollbar-minimal">
        {agents.map((agent) => (
          <li key={agent.id}>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={agent.name}
                  aria-current={openAgentId === agent.id ? "true" : undefined}
                  onClick={() => onOpenAgent(agent.id)}
                  className={key}
                >
                  <AgentAvatar
                    size={28}
                    shape={agent.shape}
                    colour={agent.colour}
                    face={agent.face}
                    status={agent.presence === "idle" ? undefined : agent.presence}
                    seed={agent.id}
                    statusRingClassName="ring-sidebar"
                  />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={10}>
                {agent.name}
              </TooltipContent>
            </Tooltip>
          </li>
        ))}
      </ul>
      <div className="flex flex-col items-center gap-1 pt-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => onSelect("settings")}
              aria-label="Settings"
              aria-current={activeModule === "settings" ? "page" : undefined}
              className={key}
            >
              <Settings className="size-[18px]" strokeWidth={1.7} aria-hidden />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={10} className="border border-border bg-popover text-popover-foreground shadow-lg">
            Settings <span className="os-kbd ml-1">G T</span>
          </TooltipContent>
        </Tooltip>
        <ThemePicker variant="rail" />
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" onClick={onExpand} aria-label="Expand sidebar" className={key}>
              <PanelGlyph />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={10} className="border border-border bg-popover text-popover-foreground shadow-lg">
            Expand sidebar <span className="os-kbd ml-1">{keyLabel("⌘B")}</span>
          </TooltipContent>
        </Tooltip>
      </div>
    </nav>
  );
}

/** The panel glyph (collapse/expand): a window with its left pane. */
function PanelGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" strokeWidth="1.4" />
      <line x1="5.5" y1="2.5" x2="5.5" y2="13.5" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

/** One small chrome button with a tooltip (footer + rail vocabulary). */
function SidebarIconButton({
  label,
  kbd,
  onClick,
  children,
}: {
  label: string;
  kbd?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          aria-label={label}
          className="si-chrome-key focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={8}>
        {label}
        {kbd && <span className="os-kbd os-kbd-on-primary ml-1">{kbd}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

/* ============================================================================
   The row vocabulary — every navigator row shares one grammar
   ========================================================================= */


/* ============================================================================
   The list's All | Unread tabs
   ========================================================================= */




/* ============================================================================
   Recent sessions (grouped by time bucket in the sessions module)
   ========================================================================= */

export { ARCHIVED_SESSIONS_KEY };
export type { SidebarSessionRow };












export function SessionStatusDot({
  status,
  className,
  animated = true,
}: {
  status: string;
  className?: string;
  /** false keeps the calm static dot even for running/waiting. Surfaces
   *  that already say "Running"/"Waiting" in words (and the Working tray)
   *  do not need a second animated signal. */
  animated?: boolean;
}) {
  const tone =
    status === "running"
      ? "bg-[var(--live)] text-[var(--live)]"
      : status === "waiting"
        ? "bg-warning text-warning"
        : status === "error"
          ? "bg-destructive text-destructive"
          : status === "sleeping"
            ? "bg-muted-foreground/50"
            : status === "done"
              ? "bg-success"
              : "bg-muted-foreground/40";
  if (animated && (status === "running" || status === "waiting")) {
    return (
      <SoftRadar
        size={13}
        label={status}
        className={cn(
          status === "waiting" ? "text-warning" : "text-[var(--live)]",
          className,
        )}
      />
    );
  }
  return (
    <span
      aria-label={status}
      className={cn("inline-block size-1.5 shrink-0 rounded-full", tone, className)}
    />
  );
}


/* ============================================================================
   The agent-first navigator
   Level 0: New agent, then every agent (manifest + live registry) with its
   avatar, live state and unread aggregate, live working sessions nested
   underneath, then the groups. Level 1: one agent's chats only, newest
   first, with a back arrow, a new-chat action and the All chats escape.
   ========================================================================= */




/** One agent's chats, newest first (the drilled list's order). */
export function agentChatRows(
  rows: readonly SidebarSessionRow[],
  agentId: string,
): SidebarSessionRow[] {
  return rows
    .filter((row) => row.agentId === agentId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}





/** The registry snapshot refreshes when a creation lands in the agents
 *  module: its lastCreatedAgentId is the one signal the shell shares with
 *  that module (the hook otherwise reads once per mount). */
function useRegistryRefreshKey(): number {
  const lastCreatedAgentId = useAgentsView((s) => s.lastCreatedAgentId);
  const [key, setKey] = useState(0);
  const seen = useRef(lastCreatedAgentId);
  useEffect(() => {
    if (seen.current === lastCreatedAgentId) return;
    seen.current = lastCreatedAgentId;
    setKey((value) => value + 1);
  }, [lastCreatedAgentId]);
  return key;
}










/* ============================================================================
   The account row: your name, how much is running, and a small menu with your
   profile, the settings and the shortcuts list.
   ========================================================================= */

function AccountMenu({
  live,
  reducedMotion,
  workspaceName,
  onOpen,
  onShortcuts,
}: {
  live: number;
  reducedMotion: boolean;
  workspaceName: string;
  onOpen: (id: ModuleId) => void;
  onShortcuts: () => void;
}) {
  const { settings } = useSettings();
  const profileName = settings?.agentName?.trim() || "";
  /* The name on top (the same fallback the profile page uses), the live run
     or the workspace underneath. */
  const displayName = profileName || "Local user";
  const initials =
    displayName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word: string) => word.charAt(0).toUpperCase())
      .join("") || "L";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Your account"
          className="si-account group focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          <span
            aria-hidden
            className="si-avatar"
          >
            <span className="text-[length:var(--t-11)] font-semibold tracking-tight">
              {initials}
            </span>
            {live > 0 && (
              <span
                className={cn(
                  "absolute -right-0.5 -top-0.5 size-2 rounded-full bg-[var(--live)] ring-2 ring-sidebar",
                  /* reduced motion keeps the dot, without the pulse */
                  !reducedMotion && "os-status-pulse",
                )}
              />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[length:var(--t-12)] font-semibold leading-tight tracking-tight text-foreground">
              {displayName}
            </span>
            <span className="block truncate text-[length:var(--t-11)] leading-tight text-muted-foreground">
              {live > 0 ? `${live} running` : workspaceName}
            </span>
          </span>
          <Settings
            className="mr-0.5 hidden size-4 shrink-0 text-muted-foreground transition-[color,transform] duration-300 ease-out group-hover:rotate-45 group-hover:text-foreground group-data-[state=open]:rotate-45 group-data-[state=open]:text-foreground motion-reduce:transition-none"
            strokeWidth={1.7}
            aria-hidden
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="start" sideOffset={6} className="w-56 p-1.5">
        <p className="px-2 pb-1.5 pt-1 text-[length:var(--t-11)] text-muted-foreground">
          {workspaceName}
        </p>
        <DropdownMenuItem onSelect={() => onOpen("profile")} className="text-[length:var(--t-13)]">
          <UserRound className="size-4" strokeWidth={1.7} aria-hidden />
          <span className="flex-1">{profileName ? "Your profile" : "Add your name"}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onOpen("settings")} className="text-[length:var(--t-13)]">
          <Settings className="size-4" strokeWidth={1.7} aria-hidden />
          <span className="flex-1">Settings</span>
          <span className="os-kbd" aria-hidden>G T</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onShortcuts} className="text-[length:var(--t-13)]">
          <Keyboard className="size-4" strokeWidth={1.7} aria-hidden />
          <span className="flex-1">Keyboard shortcuts</span>
          <span className="os-kbd" aria-hidden>?</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* ============================================================================
   Resize handle — the sidebar's right edge: pointer drag, arrow keys,
   double-click snaps home. The 12px magnetic snap lives in the clamp, so
   "put it back how it was" costs no precision.
   ========================================================================= */

function SidebarResizeHandle({
  width,
  dragging,
  onChange,
  onCommit,
  onReset,
  onDragStateChange,
}: {
  width: number;
  dragging: boolean;
  onChange: (width: number) => void;
  onCommit: (width: number) => void;
  onReset: () => void;
  onDragStateChange: (dragging: boolean) => void;
}) {
  const draggingRef = useRef(false);

  /* width, not screen x: the sidebar's own left edge anchors the math */
  const widthFromEvent = (e: { clientX: number; currentTarget: HTMLDivElement }) =>
    e.clientX -
    (e.currentTarget.parentElement?.getBoundingClientRect().left ?? 0);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuenow={width}
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      tabIndex={0}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        draggingRef.current = true;
        onDragStateChange(true);
      }}
      onPointerMove={(e) => {
        if (draggingRef.current) onChange(widthFromEvent(e));
      }}
      onPointerUp={(e) => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        e.currentTarget.releasePointerCapture(e.pointerId);
        onDragStateChange(false);
        onCommit(widthFromEvent(e));
      }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 48 : 16;
        if (e.key === "ArrowRight") {
          e.preventDefault();
          onCommit(width + step);
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          onCommit(width - step);
        } else if (e.key === "Home") {
          e.preventDefault();
          onReset();
        }
      }}
      className={cn(
        "absolute inset-y-0 right-0 z-20 w-2 cursor-col-resize outline-none",
        "after:absolute after:inset-y-0 after:right-0 after:w-px after:transition-colors after:duration-150",
        "focus-visible:after:bg-[var(--ring)]",
        dragging
          ? "after:bg-[var(--ring)]"
          : "hover:after:bg-sidebar-border",
      )}
    />
  );
}

export { SIDEBAR_WIDTH };
