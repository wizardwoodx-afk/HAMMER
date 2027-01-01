"use client";

/* ============================================================================
   SESSIONS — Toolbar
   ----------------------------------------------------------------------------
   The board's command surface: page header with live-window stats, plus the
   filter rail (query / status / source / pinned / space), the grouping
   select, the list-board switch and the density switch.
   Every filter writes straight into the workspace store's sessionFilters so
   the sidebar chips and the board header never drift out of sync.
   ========================================================================= */

import { Archive, Pin, RotateCcw, Rows2, Search, Wallet } from '@/components/ui/icons';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import { ViewTabs } from "@/components/os/primitives/view-tabs";
import { formatCost, PageHeader } from "@/components/os/primitives";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type { OsSpace, SessionSource, SessionStatus } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";

/* ————————————————————————————————————————————————————————
   Row density — local preference of the sessions module
   ———————————————————————————————————————————————————————— */

export type SessionDensity = "comfortable" | "compact";

/* ————————————————————————————————————————————————————————
   Options (fixed vocabularies — the status filter covers the five
   visible states; queued folds into waiting on the board)
   ———————————————————————————————————————————————————————— */

const VIEWS = [
  { id: "list", label: "List", name: "List view" },
  { id: "board", label: "Board", name: "Board view" },
] as const;

const STATUS_OPTIONS: { value: SessionStatus; label: string }[] = [
  { value: "running", label: "Running" },
  { value: "waiting", label: "Waiting" },
  { value: "sleeping", label: "Paused" },
  { value: "done", label: "Done" },
  { value: "error", label: "Error" },
];

/** Canonical source order — every SessionSource value, alphabetical last. */
export const SOURCE_OPTIONS: { value: SessionSource; label: string }[] = [
  { value: "web", label: "Web" },
  { value: "slack", label: "Slack" },
  { value: "teams", label: "Teams" },
  { value: "email", label: "Email" },
  { value: "trigger", label: "Trigger" },
  { value: "webhook", label: "Webhook" },
  { value: "loop", label: "Loop" },
  { value: "handoff", label: "Handoff" },
  { value: "api", label: "API" },
];

const GROUP_OPTIONS: { value: "time" | "space" | "agent" | "status"; label: string }[] = [
  { value: "time", label: "Time" },
  { value: "space", label: "Space" },
  { value: "agent", label: "Agent" },
  { value: "status", label: "Status" },
];

/* ————————————————————————————————————————————————————————
   Window stats — computed by the module over the FILTERED window
   ———————————————————————————————————————————————————————— */

export interface SessionWindowStats {
  /** sessions currently passing every filter */
  total: number;
  /** running + waiting within the window */
  live: number;
  /** sleeping within the window */
  sleeping: number;
  /** summed session cost of the window (USD) */
  cost: number;
  /** pinned within the window (effective, local set included) */
  starred: number;
}

/* ————————————————————————————————————————————————————————
   Small atoms
   ———————————————————————————————————————————————————————— */

/** The live accent dot - static tint: the count carries the meaning,
    the dot never moves (motion lives in the open session). */
function StatDot() {
  return <span aria-hidden className="size-1.5 rounded-full bg-ring" />;
}

/** Uppercase 10.5px tracking-wide meta fragment used under the title. */
function MetaItem({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[length:var(--t-11)] font-medium tabular-nums tracking-wide text-muted-foreground">
      {children}
    </span>
  );
}

/** Shared trigger look - pill, 12.5px UI text, h-9 across the rail. */
const triggerClass = "h-9 rounded-[var(--shape-control)] text-[length:var(--t-13)] gap-1.5";

/** Colored swatch used inside SelectItems for spaces. */
function SpaceSwatch({ colorToken }: { colorToken: string }) {
  return (
    <span
      aria-hidden
      className="size-2 shrink-0 rounded-full"
      style={{ background: `var(--${colorToken})` }}
    />
  );
}

/* ————————————————————————————————————————————————————————
   Toolbar
   ———————————————————————————————————————————————————————— */

export function SessionsToolbar({
  stats,
  spaces,
  density,
  onDensityChange,
  archivedView = false,
  onToggleArchived,
}: {
  stats: SessionWindowStats;
  spaces: OsSpace[];
  density: SessionDensity;
  onDensityChange: (d: SessionDensity) => void;
  /** the module is showing archived tasks instead of the active window */
  archivedView?: boolean;
  /** present when the archive bridge is usable; toggles the archived view */
  onToggleArchived?: () => void;
}) {
  const filters = useSelfImpulse((s) => s.sessionFilters);
  const setSessionFilter = useSelfImpulse((s) => s.setSessionFilter);
  const resetSessionFilters = useSelfImpulse((s) => s.resetSessionFilters);

  /* "Any filter active" ignores view preferences (group/view/density are
     lenses, not filters) — the reset pill only appears for real filters. */
  const hasActiveFilters =
    filters.query.trim() !== "" ||
    filters.status !== "all" ||
    filters.source !== "all" ||
    filters.starredOnly ||
    filters.spaceId !== null;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Sessions"
        subtitle="Every chat with every agent."
        meta={
          <>
            {stats.live > 0 && (
              <MetaItem>
                <StatDot />
                <span className="text-foreground/80">{stats.live}</span> live
              </MetaItem>
            )}
            {stats.sleeping > 0 && (
              <MetaItem>
                <span className="size-1.5 rounded-full bg-muted-foreground/50" aria-hidden />
                {stats.sleeping} sleeping
              </MetaItem>
            )}
            {stats.cost > 0 && (
              <MetaItem>
                <Wallet className="size-3 text-muted-foreground/80" strokeWidth={1.7} aria-hidden />
                {formatCost(stats.cost)} window
              </MetaItem>
            )}
            {stats.starred > 0 && (
              <MetaItem>
                <Pin className="size-3 text-muted-foreground/80" strokeWidth={1.7} aria-hidden />
                {stats.starred} pinned
              </MetaItem>
            )}
          </>
        }
        actions={
          <div className="flex items-center gap-2">
            {onToggleArchived && (
              <Button
                type="button"
                variant={archivedView ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={archivedView}
                onClick={onToggleArchived}
                className="h-9 gap-1.5 rounded-[var(--shape-control)] px-2.5 text-[length:var(--t-12)]"
              >
                <Archive className="size-3.5" strokeWidth={1.7} />
                {archivedView ? "Back to sessions" : "Archived"}
              </Button>
            )}
            {!archivedView && (
              <>
                <ViewTabs
                  label="Switch view"
                  tabs={VIEWS}
                  value={filters.viewMode === "board" ? "board" : "list"}
                  onChange={(next) => setSessionFilter("viewMode", next)}
                />

                {/* density - one toggle instead of two buttons that repeated the view icons */}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-pressed={density === "compact"}
                  onClick={() => onDensityChange(density === "compact" ? "comfortable" : "compact")}
                  className="h-9 gap-1.5 rounded-[var(--shape-control)] px-2.5 text-[length:var(--t-12)]"
                >
                  <Rows2 className="size-3.5" strokeWidth={1.7} />
                  {density === "compact" ? "Compact rows" : "Cosy rows"}
                </Button>
              </>
            )}
          </div>
        }
      />

      {/* ——— filter rail ——— */}
      <div role="search" className="flex flex-wrap items-center gap-2" aria-label="Session filters">
        {/* query */}
        <div className="relative min-w-0 flex-1 basis-52 sm:max-w-72">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
            strokeWidth={1.7}
          />
          <Input
            value={filters.query}
            onChange={(e) => setSessionFilter("query", e.target.value)}
            placeholder="Search sessions, agents, labels…"
            aria-label="Search sessions"
            className="h-9 rounded-[var(--shape-control)] border-border bg-card pl-8 text-[length:var(--t-13)] placeholder:text-muted-foreground"
          />
        </div>

        {/* status */}
        <Select
          value={filters.status}
          onValueChange={(v) => setSessionFilter("status", v as SessionStatus | "all")}
        >
          <SelectTrigger aria-label="Filter by status" className={cn(triggerClass, "w-[8.75rem]")}>
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent className="rounded-xl">
            <SelectItem value="all" className="text-[length:var(--t-13)]">
              All statuses
            </SelectItem>
            {STATUS_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value} className="text-[length:var(--t-13)]">
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* source */}
        <Select
          value={filters.source}
          onValueChange={(v) => setSessionFilter("source", v as SessionSource | "all")}
        >
          <SelectTrigger aria-label="Filter by source" className={cn(triggerClass, "w-[8.5rem]")}>
            <SelectValue placeholder="Source" />
          </SelectTrigger>
          <SelectContent className="rounded-xl">
            <SelectItem value="all" className="text-[length:var(--t-13)]">
              All sources
            </SelectItem>
            {SOURCE_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value} className="text-[length:var(--t-13)]">
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* pinned only */}
        <Toggle
          pressed={filters.starredOnly}
          onPressedChange={(v) => setSessionFilter("starredOnly", v)}
          variant="outline"
          aria-label="Show pinned sessions only"
          className={cn(
            "h-9 rounded-[var(--shape-control)] px-2.5 text-[length:var(--t-12)] font-medium transition-[background-color,border-color,color,box-shadow] duration-200 ease-out",
            filters.starredOnly &&
              "border-ring/25 bg-ring/10 text-ring hover:bg-ring/15 hover:text-ring",
          )}
        >
          <Pin
            className={cn("size-3.5 transition-colors", filters.starredOnly && "fill-current")}
            strokeWidth={1.7}
          />
          Pinned
        </Toggle>

        {/* space */}
        <Select
          value={filters.spaceId ?? "all"}
          onValueChange={(v) => setSessionFilter("spaceId", v === "all" ? null : v)}
        >
          <SelectTrigger aria-label="Filter by space" className={cn(triggerClass, "w-[9.5rem]")}>
            <SelectValue placeholder="Space" />
          </SelectTrigger>
          <SelectContent className="rounded-xl">
            <SelectItem value="all" className="text-[length:var(--t-13)]">
              All spaces
            </SelectItem>
            {spaces.map((sp) => (
              <SelectItem key={sp.id} value={sp.id} className="text-[length:var(--t-13)]">
                <span className="flex items-center gap-2">
                  <SpaceSwatch colorToken={sp.colorToken} />
                  {sp.name}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* group by — a list-view lens; disabled while the kanban is up */}
        <Select
          value={filters.groupMode}
          onValueChange={(v) =>
            setSessionFilter("groupMode", v as "time" | "space" | "agent" | "status")
          }
          disabled={filters.viewMode === "board"}
        >
          <SelectTrigger
            aria-label="Group by"
            title={filters.viewMode === "board" ? "Grouping applies to list view" : undefined}
            className={cn(triggerClass, "w-[8.75rem]")}
          >
            <SelectValue placeholder="Group by" />
          </SelectTrigger>
          <SelectContent className="rounded-xl">
            {GROUP_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value} className="text-[length:var(--t-13)]">
                Group · {o.label.toLowerCase()}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* reset — only when a real filter is narrowing the window */}
        {hasActiveFilters && (
          <Button
            variant="ghost"
            size="sm"
            onClick={resetSessionFilters}
            aria-label="Reset all session filters"
            className="h-9 gap-1.5 px-2.5 text-[length:var(--t-12)] text-muted-foreground hover:text-foreground"
          >
            <RotateCcw className="size-3.5" strokeWidth={1.7} />
            Reset
          </Button>
        )}
      </div>
    </div>
  );
}
