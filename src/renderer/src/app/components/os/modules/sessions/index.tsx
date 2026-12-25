"use client";

/* ============================================================================
   SESSIONS — Module root
   ----------------------------------------------------------------------------
   The board of boards: every conversation in the company, filterable,
   groupable, pin-able and kanban-able. Pins are written back through
   setTaskPinned; the board's column moves are a clearly-labeled local
   preview because the task update API has no status field. Filters and
   grouping live in useSelfImpulse so the sidebar chips stay in sync;
   everything else flows from useBootData().
   ========================================================================= */

import { RollingNumber } from "@/components/loaders/rolling-number";
import { useCallback, useMemo, useState } from "react";
import { MessagesSquare, RotateCcw, SearchX } from '@/components/ui/icons';
import { EmptyState, formatCost, PageBody, PageScroll } from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { useBootData, useOsBoot } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import type { OsSessionSummary } from "@/lib/types/selfimpulse";
import { taskToSessionSummary } from "@/lib/api/os-bridge";
import type { TaskSummary } from "@shared/types";
import { cn } from "@/lib/utils";
import { ArchivedSessions } from "./components/archived-sessions";
import { SessionsBoard } from "./components/sessions-board";
import { SessionsList } from "./components/sessions-list";
import { SessionsToolbar, type SessionDensity, type SessionWindowStats } from "./components/toolbar";
import { toast } from "@/lib/orbit-toast";
import { teammateToOsAgent } from "@/components/os/modules/agents/teammates";
import { useAgentRegistry } from "@/components/os/modules/session/local-agent";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";

/* ————————————————————————————————————————————————————————
   Module-scope memory — local view preferences that should survive
   the module's unmount/remount while the workspace stays open,
   and still reset cleanly on a hard reload
   ———————————————————————————————————————————————————————— */

let densityMemory: SessionDensity = "comfortable";

/** the module's top-level tab — the board, or the template gallery */

/* ————————————————————————————————————————————————————————
   Window summary footer
   ———————————————————————————————————————————————————————— */

function WindowFooter({ stats }: { stats: SessionWindowStats }) {
  return (
    <footer className="shrink-0 border-t border-border/60 bg-background px-4 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] sm:px-6">
      <div
        className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-0.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground"
        aria-live="polite"
      >
        <span>
          <RollingNumber value={stats.total} /> {stats.total === 1 ? "chat" : "chats"}
        </span>
        {stats.live > 0 && <span className="text-foreground"><RollingNumber value={stats.live} /> running now</span>}
        {stats.starred > 0 && <span>{stats.starred} pinned</span>}
        {stats.cost > 0 && <span className="ml-auto">{formatCost(stats.cost)} spent</span>}
      </div>
    </footer>
  );
}

/* ————————————————————————————————————————————————————————
   The module
   ———————————————————————————————————————————————————————— */

export function SessionsModule() {
  const data = useBootData();
  const sessionsLoaded = useOsBoot((s) => !!s.loaded.sessions);
  const filters = useSelfImpulse((s) => s.sessionFilters);
  const resetSessionFilters = useSelfImpulse((s) => s.resetSessionFilters);
  const requestNewSession = useSelfImpulse((s) => s.requestNewSession);

  /* ——— the operator's rail edits — the chat rail's renames and deletes
     apply here too, so a session speaks one name everywhere it appears — */
  const renames = useSessionListStore((s) => s.renames);
  const deleted = useSessionListStore((s) => s.deleted);

  /* ——— local view preferences (see module memory above) ——— */
  const [density, setDensity] = useState<SessionDensity>(() => densityMemory);
  /* the archived ledger is its own view, read on demand through listArchivedTasks */
  const [archivedView, setArchivedView] = useState(false);

  /* a restored task rejoins the active session list without waiting for a reload */
  const handleRestored = useCallback((task: TaskSummary) => {
    const summary = taskToSessionSummary(task);
    useOsBoot.setState((s) => ({
      data: {
        ...s.data,
        sessions: [summary, ...s.data.sessions.filter((x) => x.id !== task.id)],
      },
    }));
  }, []);

  /* the pinned Set comes straight from the task store; the pin action writes
     back through setTaskPinned and updates this store optimistically. */
  const starredIds = useMemo(() => {
    const set = new Set<string>();
    for (const s of data.sessions) if (s.starred) set.add(s.id);
    return set;
  }, [data.sessions]);

  /* ——— lookups ——— */
  /* the person's own agents live in the registry, not the manifest: without
     them a row could only print the agent's raw id */
  const { teammates } = useAgentRegistry();
  const agents = useMemo(() => {
    const known = new Set(data.agents.map((a) => a.id));
    return [
      ...data.agents,
      ...teammates.filter((t) => !known.has(t.id)).map(teammateToOsAgent),
    ];
  }, [data.agents, teammates]);
  const agentById = useMemo(() => {
    const map = new Map<string, (typeof agents)[number]>();
    for (const a of agents) map.set(a.id, a);
    return map;
  }, [agents]);

  /* ——— the filtered window ——— */
  const filtered = useMemo(() => {
    const q = filters.query.trim().toLowerCase();
    return data.sessions
      .filter((s) => !deleted[s.id])
      .map((s) => {
        const rename = renames[s.id];
        return rename ? { ...s, title: rename } : s;
      })
      .filter((s) => {
        if (filters.status !== "all" && s.status !== filters.status) return false;
        if (filters.source !== "all" && s.source !== filters.source) return false;
        if (filters.spaceId !== null && s.spaceId !== filters.spaceId) return false;
        if (filters.starredOnly && !starredIds.has(s.id)) return false;
        if (q) {
          const agent = agentById.get(s.agentId);
          const haystack = [
            s.title,
            s.preview,
            agent?.name ?? "",
            agent?.slug ?? "",
            ...s.labels.map((l) => l.name),
          ]
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [data.sessions, filters.query, filters.status, filters.source, filters.spaceId, filters.starredOnly, starredIds, agentById, renames, deleted]);

  /* ——— window stats (all four meta numbers describe the window) ——— */
  const stats: SessionWindowStats = useMemo(() => {
    let live = 0;
    let sleeping = 0;
    let cost = 0;
    let starred = 0;
    for (const s of filtered) {
      if (s.status === "running" || s.status === "waiting") live += 1;
      if (s.status === "sleeping") sleeping += 1;
      cost += s.usage.cost;
      if (starredIds.has(s.id)) starred += 1;
    }
    return { total: filtered.length, live, sleeping, cost, starred };
  }, [filtered, starredIds]);

  /* ——— pin through the task bridge, then the store mirrors it ——— */
  const toggleStar = async (session: OsSessionSummary) => {
    const next = !starredIds.has(session.id);
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (!api || typeof api.setTaskPinned !== "function") {
      toast.error("Pin is unavailable", {
        description: "This build does not expose the task bridge.",
      });
      return;
    }
    try {
      await api.setTaskPinned(session.id, next);
      useOsBoot.setState((s) => ({
        data: {
          ...s.data,
          sessions: s.data.sessions.map((x) =>
            x.id === session.id ? { ...x, starred: next } : x,
          ),
        },
      }));
      const shortTitle =
        session.title.length > 42 ? `${session.title.slice(0, 42)}…` : session.title;
      toast.success(next ? `Pinned · ${shortTitle}` : `Unpinned · ${shortTitle}`);
    } catch (err) {
      toast.error("Could not update the pin", {
        description:
          err instanceof Error ? err.message : "the backend rejected the request",
      });
    }
  };

  const isBoard = filters.viewMode === "board";
  const noSessions = sessionsLoaded && data.sessions.length === 0;
  const showEmpty = sessionsLoaded && data.sessions.length > 0 && filtered.length === 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
          {/* ——— toolbar zone (scrolls itself only when the board fills the rest) ——— */}
          <div
            className={cn(
              "shrink-0",
              isBoard && "scrollbar-minimal max-h-[60%] overflow-y-auto",
            )}
          >
            <div className="mx-auto w-full max-w-6xl px-4 pt-6 sm:px-6">
              <SessionsToolbar
                stats={stats}
                spaces={data.spaces}
                density={density}
                onDensityChange={(d) => {
                  densityMemory = d;
                  setDensity(d);
                }}
                archivedView={archivedView}
                onToggleArchived={() => setArchivedView((value) => !value)}
              />
            </div>
          </div>

          {/* ——— content zone ——— */}
          {archivedView ? (
            <div className="min-h-0 flex-1">
              <ArchivedSessions onRestored={handleRestored} />
            </div>
          ) : noSessions ? (
            <div className="min-h-0 flex-1">
              <EmptyState
                icon={MessagesSquare}
                title="No sessions yet"
                description="Every conversation lives here once it starts. Begin one from the composer and it lands on this board."
                className="py-10"
                action={
                  <Button
                    size="sm"
                    onClick={requestNewSession}
                    className="h-8 gap-1.5 text-[length:var(--t-12)]"
                  >
                    <MessagesSquare className="size-3.5" strokeWidth={1.7} />
                    Start a session
                  </Button>
                }
              >
                {/* round ten: a ghost of the populated board — the shape the
                    first session will take, so the empty surface teaches
                    instead of just apologizing. Decorative only. */}
                <div aria-hidden className="mt-2 w-full max-w-md space-y-2 opacity-50">
                  {[82, 64, 74].map((width, i) => (
                    <div
                      key={i}
                      className="flex items-center gap-3 rounded-xl border border-border/70 bg-card/50 px-3 py-2.5"
                    >
                      <span className="size-7 shrink-0 rounded-full bg-foreground/10" />
                      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <span
                          className="h-2 rounded-full bg-foreground/15"
                          style={{ width: `${width}%` }}
                        />
                        <span className="h-2 w-2/5 rounded-full bg-foreground/10" />
                      </span>
                      <span className="h-4 w-12 shrink-0 rounded-full bg-foreground/10" />
                    </div>
                  ))}
                </div>
              </EmptyState>
            </div>
          ) : showEmpty ? (
            <div className="min-h-0 flex-1">
              <EmptyState
                icon={SearchX}
                title="No sessions match"
                description="The current filters narrow the window to zero. Loosen a filter or reset the window."
                className="py-10"
                action={
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={resetSessionFilters}
                    className="h-8 gap-1.5 text-[length:var(--t-12)]"
                  >
                    <RotateCcw className="size-3.5" strokeWidth={1.7} />
                    Reset filters
                  </Button>
                }
              />
            </div>
          ) : !sessionsLoaded && data.sessions.length === 0 ? (
            /* a genuine first load: the shape of what is coming. A refresh keeps the board already on screen. */
            <div className="mx-auto w-full max-w-6xl px-4 pt-6 sm:px-6">
<PageSkeleton kind="rows" label="Loading sessions" />
</div>
          ) : isBoard ? (
            <div className="min-h-0 flex-1 pt-4">
              <SessionsBoard
                sessions={filtered}
                agents={agents}
                spaces={data.spaces}
                starredIds={starredIds}
              />
            </div>
          ) : (
            <PageScroll>
              <PageBody className="pt-5 pb-8">
                <SessionsList
                  sessions={filtered}
                  agents={agents}
                  spaces={data.spaces}
                  starredIds={starredIds}
                  onToggleStar={toggleStar}
                  density={density}
                />
              </PageBody>
            </PageScroll>
          )}

          {/* ——— sticky-ish window summary ——— */}
          {!archivedView && <WindowFooter stats={stats} />}
    </div>
  );
}

export default SessionsModule;
