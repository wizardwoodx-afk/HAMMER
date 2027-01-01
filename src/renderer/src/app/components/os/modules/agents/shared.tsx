"use client";

/* ============================================================================
   AGENTS module — shared vocabulary
   ----------------------------------------------------------------------------
   Local primitives shared by the roster, departments and detail views: mono
   chips, permission-mode badges, the detail tab bar, and a handful of pure
   helpers (weekly activity from real sessions, roster maxima). Nothing here
   reaches outside the module's own folder.
   ========================================================================= */

import { type ReactNode, useEffect, useRef } from "react";
import { ChevronRight } from '@/components/ui/icons';
import type { AgentStatus, OsAgent, OsSessionSummary, PermissionMode } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";

/* ————————————————————————————————————————————————————————
   Chips
   ———————————————————————————————————————————————————————— */

/** Small mono chip — models, commands, tool names. */
export function MonoChip({
  children,
  className,
  tone = "default",
  title,
}: {
  children: ReactNode;
  className?: string;
  tone?: "default" | "accent";
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex max-w-full items-center truncate rounded-[var(--shape-control)] border px-1.5 py-0.5 font-mono text-[length:var(--t-11)] font-medium",
        tone === "accent"
          ? "border-ring/25 bg-ring/10 text-ring"
          : "border-border bg-secondary/50 text-muted-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** A named chip with a small colored status dot (connectors). */
export function DotChip({
  children,
  dotClass,
  className,
}: {
  children: ReactNode;
  /** tailwind background utility, e.g. "bg-success" */
  dotClass: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 truncate rounded-[var(--shape-control)] border border-border bg-secondary/50 px-1.5 py-0.5 text-[length:var(--t-11)] font-medium text-muted-foreground",
        className,
      )}
    >
      <span className={cn("size-1.5 shrink-0 rounded-full", dotClass)} aria-hidden />
      <span className="truncate">{children}</span>
    </span>
  );
}

/* ————————————————————————————————————————————————————————
   Permission modes
   ———————————————————————————————————————————————————————— */

export const PERMISSION_MODES: PermissionMode[] = [
  "read_only",
  "default",
  "auto_approve",
  "plan_first",
];

const MODE_TONES: Record<PermissionMode, string> = {
  read_only: "border-border bg-muted text-muted-foreground",
  default: "border-ring/25 bg-ring/10 text-ring",
  auto_approve: "border-success/25 bg-success/10 text-success",
  plan_first: "border-warning/25 bg-warning/10 text-warning",
};

const MODE_LABELS: Record<PermissionMode, string> = {
  read_only: "read only",
  default: "default",
  auto_approve: "auto approve",
  plan_first: "plan first",
};

export const MODE_LEGEND: Record<PermissionMode, string> = {
  read_only: "The tool runs and returns data — nothing is ever written.",
  default: "Each call asks first; the approver signs off before it runs.",
  auto_approve: "The agent may act without asking. Low-blast-radius tools only.",
  plan_first: "A plan must be approved once, then the whole plan executes.",
};

export function ModeBadge({ mode }: { mode: PermissionMode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-[var(--shape-control)] border px-1.5 py-0.5 font-mono text-[length:var(--t-11)] font-medium",
        MODE_TONES[mode],
      )}
    >
      {MODE_LABELS[mode]}
    </span>
  );
}

/* ————————————————————————————————————————————————————————
   Status filter vocabulary
   ———————————————————————————————————————————————————————— */

export const STATUS_OPTIONS: { value: AgentStatus | "all"; label: string }[] = [
  { value: "all", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "working", label: "Working" },
  { value: "waiting", label: "Waiting" },
  { value: "sleeping", label: "Sleeping" },
  { value: "error", label: "Error" },
  { value: "draft", label: "Draft" },
];

/* ————————————————————————————————————————————————————————
   Detail tab bar (local state, not the store)
   ------------------------------------------------------------------
   The chats lead; the deeper views sit beside them. The settings have a panel
   of their own and are never behind a tab.
   ———————————————————————————————————————————————————————— */

export const DETAIL_TABS = [
  { id: "sessions", label: "Chats" },
  { id: "overview", label: "Overview" },
  { id: "knowledge", label: "Knowledge" },
  { id: "prompt", label: "Prompt & permissions" },
  { id: "skills", label: "Skills" },
  { id: "stats", label: "Stats" },
] as const;

export type DetailTab = (typeof DETAIL_TABS)[number]["id"];

/** What a rail row's menu may ask the detail to reveal: a tab or settings. */
export type DetailTabTarget = DetailTab | "settings";

export function DetailTabBar({
  active,
  onChange,
  sessionCount,
  skillCount,
  className,
}: {
  active: DetailTab;
  onChange: (tab: DetailTab) => void;
  sessionCount?: number;
  skillCount?: number;
  className?: string;
}) {
  const activeIndex = DETAIL_TABS.findIndex((tab) => tab.id === active);
  const move = (delta: 1 | -1) => {
    const next = DETAIL_TABS[(activeIndex + delta + DETAIL_TABS.length) % DETAIL_TABS.length];
    if (!next) return;
    onChange(next.id);
    requestAnimationFrame(() => document.getElementById(`agent-tab-${next.id}`)?.focus());
  };
  return (
    <div
      role="tablist"
      aria-label="Agent detail sections"
      className={cn("flex items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-border", className)}
    >
      {DETAIL_TABS.map((tab) => {
        const selected = tab.id === active;
        const count =
          tab.id === "sessions" ? sessionCount : tab.id === "skills" ? skillCount : undefined;
        return (
          <button
            key={tab.id}
            id={`agent-tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`agent-tabpanel-${tab.id}`}
            aria-label={tab.label}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.id)}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight") {
                event.preventDefault();
                move(1);
              } else if (event.key === "ArrowLeft") {
                event.preventDefault();
                move(-1);
              }
            }}
            className={cn(
              "relative whitespace-nowrap px-3 py-2.5 text-[length:var(--t-12)] font-medium transition-colors",
              "hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              selected ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <span className="flex items-center gap-1.5">
              {tab.label}
              {count != null && (
                <span className="tabular-nums text-[length:var(--t-11)] font-normal text-muted-foreground">
                  {count}
                </span>
              )}
            </span>
            {selected && (
              <span
                aria-hidden
                className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-foreground"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Section label — the 10.5px uppercase tracking label
   ———————————————————————————————————————————————————————— */

export function MicroLabel({
  children,
  className,
  count,
}: {
  children: ReactNode;
  className?: string;
  count?: number | string;
}) {
  return (
    <p
      className={cn(
        "flex items-baseline gap-1.5 text-[length:var(--t-11)] font-medium text-muted-foreground",
        className,
      )}
    >
      {children}
      {count != null && <span className="tabular-nums normal-case">{count}</span>}
    </p>
  );
}

/* ————————————————————————————————————————————————————————
   Prose bio paragraph
   ———————————————————————————————————————————————————————— */

export function BioProse({ bio, className }: { bio: string; className?: string }) {
  const paragraphs = bio.split("\n").filter((line) => line.trim().length > 0);
  return (
    <div className={cn("space-y-2.5 text-[length:var(--t-13)] leading-relaxed text-foreground/90", className)}>
      {paragraphs.map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Scroll helper — jump to a named section inside the page scroll
   ———————————————————————————————————————————————————————— */

export const PROMPT_SECTION_ID = "agent-detail-prompt";

export function useScrollToSection() {
  const raf = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (raf.current != null) cancelAnimationFrame(raf.current);
    };
  }, []);
  return (id: string) => {
    if (typeof document === "undefined") return;
    // wait a frame so the tab pane has mounted before we look for it
    raf.current = requestAnimationFrame(() => {
      const reduced =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      document.getElementById(id)?.scrollIntoView?.({
        behavior: reduced ? "auto" : "smooth",
        block: "start",
      });
    });
  };
}

/* ————————————————————————————————————————————————————————
   Pure helpers — numbers derived from the roster
   ———————————————————————————————————————————————————————— */

export interface RosterMax {
  sessions: number;
  tokens: number;
  cost: number;
  success: number;
}

export function rosterMaxima(agents: OsAgent[]): RosterMax {
  let sessions = 0;
  let tokens = 0;
  let cost = 0;
  let success = 0;
  for (const a of agents) {
    if (a.stats.sessionsCompleted > sessions) sessions = a.stats.sessionsCompleted;
    if (a.stats.totalTokens > tokens) tokens = a.stats.totalTokens;
    if (a.stats.totalCost > cost) cost = a.stats.totalCost;
    if (a.stats.successRate > success) success = a.stats.successRate;
  }
  return { sessions, tokens, cost, success };
}

/**
 * Seven "sessions per day" bars for the stats pane, counted from the agent's
 * real session timestamps: the local calendar day of `startedAt` (falling back
 * to `updatedAt`), oldest first, ending today. A day with no session is a real
 * zero, and an unparsable stamp is skipped, never guessed.
 */
export function weeklyActivity(sessions: OsSessionSummary[], now = new Date()): number[] {
  const dayOf = (d: Date): string =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const days: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    days.push(dayOf(d));
  }
  const counts = new Map<string, number>(days.map((day) => [day, 0]));
  for (const session of sessions) {
    const at = new Date(session.startedAt || session.updatedAt);
    if (Number.isNaN(at.getTime())) continue;
    const day = dayOf(at);
    const current = counts.get(day);
    if (current !== undefined) counts.set(day, current + 1);
  }
  return days.map((day) => counts.get(day) ?? 0);
}

/** Day-of-week letters for the last 7 days, oldest first. */
export function lastSevenDayLabels(now = new Date()): string[] {
  const letters = ["S", "M", "T", "W", "T", "F", "S"];
  const out: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    out.push(letters[d.getDay()] ?? "-");
  }
  return out;
}

/* ————————————————————————————————————————————————————————
   Breadcrumb — used inside the detail header
   ———————————————————————————————————————————————————————— */

export function Crumb({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick?: () => void;
}) {
  return (
    <span className="flex items-center gap-1 text-[length:var(--t-11)] text-muted-foreground">
      {onClick ? (
        <button
          type="button"
          onClick={onClick}
          className="rounded-[var(--shape-control)] transition-[color,background-color] duration-200 ease-out hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          {children}
        </button>
      ) : (
        <span className="truncate">{children}</span>
      )}
      <ChevronRight className="size-3 opacity-50" strokeWidth={1.6} aria-hidden />
    </span>
  );
}
