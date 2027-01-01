"use client";

/* ============================================================================
   AGENTS module — the roster tab
   ----------------------------------------------------------------------------
   Everyone who works here, as faces side by side or as a straight list. The
   bar holds who to show, a find field, and one key each for narrowing and for
   the drawing. The department filter is owned by the module so the departments
   view can hand one over and jump back.
   ========================================================================= */

import { useDeferredValue, useMemo, useState } from "react";
import { LayoutGrid, List, Search, SearchX, SlidersHorizontal, Users } from '@/components/ui/icons';
import type { AgentStatus, Department, DepartmentId, OsAgent, OsSessionSummary } from "@/lib/types/selfimpulse";
import { EmptyState, timeAgo } from "@/components/os/primitives";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { STATUS_OPTIONS } from "./shared";
import { AgentCard } from "./agent-card";
import { unreadByAgent } from "./agent-sidebar-row";
import type { RosterView } from "./agents-view-store";
import { EphemeralSubagentsPanel } from "./ephemeral-subagents-panel";
import { SwitchboardPanel } from "./switchboard-panel";
import { CoworkerTemplatesPanel } from "./coworker-templates-panel";
import type { CoworkerBlueprint } from "./coworker-blueprints";
import type { TeammateView } from "./teammates";

type SortMode = "name" | "department" | "sessions" | "success";

const SORT_OPTIONS: { value: SortMode; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "department", label: "Department" },
  { value: "sessions", label: "Most sessions" },
  { value: "success", label: "Success rate" },
];

export interface RosterTabProps {
  agents: OsAgent[];
  /** every chat, for unread marks and the last thing each agent did */
  sessions?: OsSessionSummary[];
  departments: Department[];
  /** owned by the module — departments tab sets it and jumps over */
  departmentFilter: DepartmentId | "all";
  onDepartmentFilter: (dept: DepartmentId | "all") => void;
  /** called when a ready-made coworker blueprint is hired in one click */
  onHiredTemplate?: (created: TeammateView | null) => void;
  /** called when a user clicks Customize on a ready-made coworker blueprint */
  onCustomizeTemplate?: (blueprint: CoworkerBlueprint) => void;
}

const NO_SESSIONS: OsSessionSummary[] = [];
const PAGE_VIEW_KEY = "selfimpulse.roster-page-view.v1";

function readPageView(): RosterView {
  try {
    return window.localStorage.getItem(PAGE_VIEW_KEY) === "list" ? "list" : "tiles";
  } catch {
    return "tiles";
  }
}

const BAR_KEY =
  "relative flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-[background-color,color,transform] duration-150 ease-out hover:bg-foreground/[0.06] hover:text-foreground active:scale-95 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";

export function RosterTab({
  agents,
  sessions = NO_SESSIONS,
  departments,
  departmentFilter,
  onDepartmentFilter,
  onHiredTemplate,
  onCustomizeTemplate,
}: RosterTabProps) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<AgentStatus | "all">("all");
  const [sort, setSort] = useState<SortMode>("name");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [view, setViewState] = useState<RosterView>(readPageView);
  const setView = (next: RosterView) => {
    setViewState(next);
    try {
      window.localStorage.setItem(PAGE_VIEW_KEY, next);
    } catch {
      /* the choice still holds for this visit */
    }
  };
  const unread = useSessionListStore((state) => state.unread);
  const renames = useSessionListStore((state) => state.renames);
  const unreadBy = useMemo(() => unreadByAgent(sessions, unread), [sessions, unread]);
  const lastChats = useMemo(() => {
    const newest = new Map<string, OsSessionSummary>();
    for (const session of sessions) {
      const seen = newest.get(session.agentId);
      if (!seen || session.updatedAt > seen.updatedAt) newest.set(session.agentId, session);
    }
    return newest;
  }, [sessions]);
  const deferredQuery = useDeferredValue(query);

  const deptName = useMemo(() => {
    const map = new Map<DepartmentId, string>();
    for (const d of departments) map.set(d.id, d.name);
    return map;
  }, [departments]);

  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const list = agents.filter((a) => {
      if (departmentFilter !== "all" && a.department !== departmentFilter) return false;
      if (status !== "all" && a.status !== status) return false;
      if (unreadOnly && !unreadBy.has(a.id)) return false;
      if (q) {
        const haystack = [
          a.name,
          a.slug,
          a.title,
          a.role,
          ...a.tools,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...list];
    switch (sort) {
      case "name":
        sorted.sort((a, b) => a.name.localeCompare(b.name));
        break;
      case "department":
        sorted.sort(
          (a, b) =>
            (deptName.get(a.department) ?? a.department).localeCompare(
              deptName.get(b.department) ?? b.department,
            ) || a.name.localeCompare(b.name),
        );
        break;
      case "sessions":
        sorted.sort((a, b) => b.stats.sessionsCompleted - a.stats.sessionsCompleted);
        break;
      case "success":
        sorted.sort((a, b) => b.stats.successRate - a.stats.successRate);
        break;
    }
    return sorted;
  }, [agents, departmentFilter, status, sort, deferredQuery, deptName, unreadOnly, unreadBy]);

  const clearFilters = () => {
    setQuery("");
    setStatus("all");
    setUnreadOnly(false);
    onDepartmentFilter("all");
  };

  const lastChatOf = (id: string) => {
    const chat = lastChats.get(id);
    return chat
      ? { title: renames[chat.id] ?? chat.title, when: timeAgo(chat.updatedAt) }
      : undefined;
  };

  return (
    <div className="space-y-5">
      {/* ——— one bar: who, find, narrow, draw ——— */}
      {agents.length > 0 && (
        <div className="flex h-9 items-center gap-1">
          <div role="group" aria-label="Which agents" className="flex items-center">
            {([false, true] as const).map((only) => (
              <button
                key={String(only)}
                type="button"
                aria-pressed={unreadOnly === only}
                onClick={() => setUnreadOnly(only)}
                className={cn(
                  "h-8 rounded-lg px-2.5 text-[length:var(--t-14)] font-medium tabular-nums transition-colors duration-150 first:-ml-2.5 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                  unreadOnly === only
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {only ? "Unread" : "All"}
                {only && unreadBy.size > 0 && (
                  <span className="ml-1.5 text-muted-foreground">{unreadBy.size}</span>
                )}
              </button>
            ))}
          </div>
          <label className="relative ml-auto w-full max-w-56">
            <Search
              className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              strokeWidth={1.7}
              aria-hidden
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find an agent"
              aria-label="Search agents"
              className="composer-quiet h-8 w-full bg-transparent pl-8 pr-2 text-[length:var(--t-13)] text-foreground outline-none placeholder:text-muted-foreground"
            />
          </label>
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" aria-label="Filter and sort" title="Filter and sort" className={BAR_KEY}>
                <SlidersHorizontal className="size-4" strokeWidth={1.7} aria-hidden />
                {(departmentFilter !== "all" || status !== "all") && (
                  <span aria-hidden className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-foreground" />
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-60 space-y-3 p-3">
              <label className="block space-y-1.5 text-[length:var(--t-12)] text-muted-foreground">
                <span>Status</span>
                <Select value={status} onValueChange={(v) => setStatus(v as AgentStatus | "all")}>
                  <SelectTrigger aria-label="Filter by status" className="h-8 w-full">
                    <SelectValue placeholder="Status" />
                  </SelectTrigger>
                  <SelectContent>
                    {STATUS_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              {departments.length > 0 && (
                <label className="block space-y-1.5 text-[length:var(--t-12)] text-muted-foreground">
                  <span>Department</span>
                  <Select
                    value={departmentFilter}
                    onValueChange={(v) => onDepartmentFilter(v as DepartmentId | "all")}
                  >
                    <SelectTrigger aria-label="Filter by department" className="h-8 w-full">
                      <SelectValue placeholder="Department" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All departments</SelectItem>
                      {departments.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          {d.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              )}
              <label className="block space-y-1.5 text-[length:var(--t-12)] text-muted-foreground">
                <span>Order</span>
                <Select value={sort} onValueChange={(v) => setSort(v as SortMode)}>
                  <SelectTrigger aria-label="Sort agents" className="h-8 w-full">
                    <SelectValue placeholder="Order" />
                  </SelectTrigger>
                  <SelectContent>
                    {SORT_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
            </PopoverContent>
          </Popover>
          <button
            type="button"
            aria-label={view === "tiles" ? "Show as a list" : "Show as tiles"}
            title={view === "tiles" ? "Show as a list" : "Show as tiles"}
            onClick={() => setView(view === "tiles" ? "list" : "tiles")}
            className={BAR_KEY}
          >
            {view === "tiles" ? (
              <List className="size-4" strokeWidth={1.7} aria-hidden />
            ) : (
              <LayoutGrid className="size-4" strokeWidth={1.7} aria-hidden />
            )}
          </button>
        </div>
      )}

      {/* ——— results ——— */}
      {filtered.length === 0 ? (
        agents.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No agents yet"
            description="Make one with New agent. Give it a name, a face and a job, and it is ready to work."
            className="panel-surface"
          />
        ) : (
          <EmptyState
            icon={SearchX}
            title="No agents match"
            description="Nobody fits this search. Clear it to see everyone."
            action={
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-3 py-1.5 text-[length:var(--t-12)] font-medium text-foreground transition-[background-color,border-color,color,box-shadow,transform] duration-200 ease-out hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]"
              >
                <Users className="size-3.5" strokeWidth={1.7} />
                Show all agents
              </button>
            }
            className="panel-surface"
          />
        )
      ) : (
        <div
          role="list"
          aria-label="Agent cards"
          data-view={view}
          className={
            view === "tiles"
              ? "si-cascade grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-3"
              : "si-cascade -mx-2 space-y-0.5"
          }
        >
          {filtered.map((agent) => (
            <div
              role="listitem"
              key={agent.id}
              className="flex min-w-0"
            >
              <AgentCard
                agent={agent}
                view={view}
                unread={unreadBy.get(agent.id)?.count}
                lastChat={lastChatOf(agent.id)}
              />
            </div>
          ))}
        </div>
      )}

      {/* ——— ready-made coworkers for both PersonalSpace and WorkSpace ——— */}
      {onHiredTemplate && onCustomizeTemplate && (
        <CoworkerTemplatesPanel
          existingNames={agents.map((a) => a.name)}
          onHired={onHiredTemplate}
          onCustomize={onCustomizeTemplate}
        />
      )}

      {/* ——— background subagents on the switchboard ——— */}
      <SwitchboardPanel />

      {/* ——— event-triggered ephemeral sub-agents ——— */}
      <EphemeralSubagentsPanel />
    </div>
  );
}
