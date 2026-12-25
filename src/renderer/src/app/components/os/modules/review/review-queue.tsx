"use client";

/* ============================================================================
   REVIEW — Queue view
   ----------------------------------------------------------------------------
   The change-request queue: page header with window stats, the read-only
   "Review rules" popover, the filter rail (status / needs me / sort), the CR
   list, and a sticky window-summary footer. Every number in the header and
   footer describes the FILTERED window, never the raw queue.
   ========================================================================= */

import { useMemo, useState, type ReactNode } from "react";
import {
  GitPullRequest,
  ListChecks,
  RotateCcw,
  SearchX,
  ScrollText,
  UserCheck,
  Zap,
} from '@/components/ui/icons';
import {
  EmptyState,
  PageBody,
  PageHeader,
  PageScroll,
} from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type {
  ChangeRequestStatus,
  OsAgent,
  OsChangeRequest,
} from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { LOCAL_AUTHOR_ID } from "./author-avatar";
import { CrRow } from "./cr-row";
import { StartHere, type Starter } from "@/components/os/start-here";

/* jobs worth giving an agent while this page is empty */
const STARTERS: Starter[] = [
  {
    title: "Check a piece of work",
    prompt: "Look over [file or folder] and tell me what you would change, most important first. Do not change anything yet.",
  },
  {
    title: "Compare two versions",
    prompt: "Compare [old file] with [new file] and tell me what changed and whether anything important was lost.",
  },
];

/* ————————————————————————————————————————————————————————
   The reviewer of record for locally-authored notes
   ———————————————————————————————————————————————————————— */

/* The operator themselves: no member row exists in the boot roster, so the
   id names the local author and resolution renders it as "You" (or the local
   profile's name) instead of a person who was never on the roster. */
export const ME_ID = LOCAL_AUTHOR_ID;

/* ————————————————————————————————————————————————————————
   Filter vocabulary
   ———————————————————————————————————————————————————————— */

export type CrStatusFilter = ChangeRequestStatus | "all";
export type CrSortMode = "newest" | "files" | "additions";

export interface QueueFilters {
  status: CrStatusFilter;
  sort: CrSortMode;
}

export const DEFAULT_QUEUE_FILTERS: QueueFilters = {
  status: "all",
  sort: "newest",
};

/* module-scope memory — the queue's lenses survive remounts, reset on reload */
let filtersMemory: QueueFilters | null = null;

const STATUS_OPTIONS: { value: ChangeRequestStatus; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "changes_requested", label: "Changes requested" },
  { value: "approved", label: "Approved" },
  { value: "merged", label: "Merged" },
  { value: "closed", label: "Closed" },
];

const SORT_OPTIONS: { value: CrSortMode; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "files", label: "Most files" },
  { value: "additions", label: "Most additions" },
];

/* ————————————————————————————————————————————————————————
   Window stats — every header/footer number describes the window
   ———————————————————————————————————————————————————————— */

export interface QueueWindowStats {
  total: number;
  open: number;
  changesRequested: number;
  approved: number;
  merged: number;
  additions: number;
  deletions: number;
}

/* ————————————————————————————————————————————————————————
   Review rules — read-only policy popover, four bullet lines
   ———————————————————————————————————————————————————————— */

const RULES: { icon: typeof GitPullRequest; line: string }[] = [
  {
    icon: GitPullRequest,
    line: "Agents never push to main — every change lands as a change request, however small.",
  },
  {
    icon: UserCheck,
    line: "A person approves each merge — the reviewer is assigned by ownership of the code touched.",
  },
  {
    icon: ListChecks,
    line: "When a branch reports checks, a failing suite blocks the merge; a branch with no checks says so.",
  },
  {
    icon: Zap,
    line: "Applying a change request is the merge step, and Rook records the decision.",
  },
];

function ReviewRulesButton() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-9 gap-1.5 px-2.5 text-[length:var(--t-13)]"
        >
          <ScrollText className="size-3.5" strokeWidth={1.7} />
          Review rules
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-85 rounded-xl p-0">
        <div className="border-b border-border px-4 py-3">
          <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
            Review rules
          </p>
          <p className="mt-1 text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
            The policy every change to main follows — read-only, set company-wide.
          </p>
        </div>
        <ul className="flex flex-col gap-3 px-4 py-3.5">
          {RULES.map(({ icon: Icon, line }) => (
            <li key={line} className="flex items-start gap-2.5">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-border bg-secondary/60">
                <Icon className="size-3 text-foreground/70" strokeWidth={1.7} aria-hidden />
              </span>
              <p className="text-[length:var(--t-13)] leading-relaxed text-foreground/90">{line}</p>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/* ————————————————————————————————————————————————————————
   Small atoms
   ———————————————————————————————————————————————————————— */

/** Uppercase 10.5px tracking meta fragment used under the title. */
function MetaItem({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[length:var(--t-11)] font-medium tabular-nums tracking-wide text-muted-foreground">
      {children}
    </span>
  );
}

/** Shared trigger look — pill, 12.5px UI text, h-9 across the rail. */
const triggerClass = "h-9 rounded-[var(--shape-control)] text-[length:var(--t-13)] gap-1.5";

/* ————————————————————————————————————————————————————————
   The queue
   ———————————————————————————————————————————————————————— */

export function ReviewQueue({
  crs,
  agents,
  rook,
}: {
  /** effective CRs - local notes already applied */
  crs: OsChangeRequest[];
  agents: OsAgent[];
  /** optional panel rendered under the page header (the Rook worker) */
  rook?: ReactNode;
}) {
  const setActiveChangeRequestId = useSelfImpulse((s) => s.setActiveChangeRequestId);
  const [filters, setFilters] = useState<QueueFilters>(
    () => filtersMemory ?? DEFAULT_QUEUE_FILTERS,
  );

  const persist = (next: QueueFilters) => {
    filtersMemory = next;
    setFilters(next);
  };

  /* ——— lookups ——— */
  const agentById = useMemo(() => {
    const map = new Map<string, OsAgent>();
    for (const a of agents) map.set(a.id, a);
    return map;
  }, [agents]);

  /* ——— the filtered window ——— */
  const window = useMemo(() => {
    const filtered = crs.filter((cr) => {
      if (filters.status !== "all" && cr.status !== filters.status) return false;
      return true;
    });

    const sorted = [...filtered].sort((a, b) => {
      switch (filters.sort) {
        case "files":
          if (b.files.length !== a.files.length) return b.files.length - a.files.length;
          break;
        case "additions":
          if (b.additions !== a.additions) return b.additions - a.additions;
          break;
        default:
          break;
      }
      /* newest last-writer wins every tie */
      return b.updatedAt.localeCompare(a.updatedAt);
    });

    return sorted;
  }, [crs, filters.status, filters.sort]);

  /* ——— window stats ——— */
  const stats = useMemo<QueueWindowStats>(() => {
    let open = 0;
    let changesRequested = 0;
    let approved = 0;
    let merged = 0;
    let additions = 0;
    let deletions = 0;
    for (const cr of window) {
      if (cr.status === "open") open += 1;
      if (cr.status === "changes_requested") changesRequested += 1;
      if (cr.status === "approved") approved += 1;
      if (cr.status === "merged") merged += 1;
      additions += cr.additions;
      deletions += cr.deletions;
    }
    return { total: window.length, open, changesRequested, approved, merged, additions, deletions };
  }, [window]);

  const hasActiveFilters = filters.status !== "all";
  const queueEmpty = crs.length === 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageScroll className="min-h-0 flex-1">
        <PageBody className="pb-8">
          <PageHeader
            title="Review"
            subtitle="Changes your agents made, waiting for your approval."
            meta={stats.total === 0 ? undefined : (
              <>
                <MetaItem>
                  <GitPullRequest className="size-3 text-ring" strokeWidth={1.7} aria-hidden />
                  <span className="text-foreground/80">{stats.open}</span> open
                </MetaItem>
                <MetaItem>
                  <span className="size-1.5 rounded-full bg-warning" aria-hidden />
                  <span className="text-foreground/80">{stats.changesRequested}</span> changes
                  requested
                </MetaItem>
                <MetaItem>
                  <span className="font-mono text-success">+{stats.additions}</span>
                  <span className="font-mono text-destructive">−{stats.deletions}</span>
                  lines
                </MetaItem>
              </>
            )}
            actions={<ReviewRulesButton />}
          />

          {rook}

          {/* ——— filter rail ——— (hidden only when the queue itself is
               empty — filters over zero items are illogical chrome, same
               rule as Apps; a filter-narrowed-to-zero queue keeps the rail
               so the user can reset) */}
          {!queueEmpty && (
          <div
            role="search"
            aria-label="Change request filters"
            className="mt-4 flex flex-wrap items-center gap-2"
          >
            <Select
              value={filters.status}
              onValueChange={(v) =>
                persist({ ...filters, status: v as CrStatusFilter })
              }
            >
              <SelectTrigger aria-label="Filter by status" className={cn(triggerClass, "w-40")}>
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

            <Select
              value={filters.sort}
              onValueChange={(v) => persist({ ...filters, sort: v as CrSortMode })}
            >
              <SelectTrigger aria-label="Sort change requests" className={cn(triggerClass, "w-38")}>
                <SelectValue placeholder="Sort" />
              </SelectTrigger>
              <SelectContent className="rounded-xl">
                {SORT_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value} className="text-[length:var(--t-13)]">
                    Sort · {o.label.toLowerCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {hasActiveFilters && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => persist(DEFAULT_QUEUE_FILTERS)}
                aria-label="Reset change request filters"
                className="h-9 gap-1.5 px-2.5 text-[length:var(--t-12)] text-muted-foreground hover:text-foreground"
              >
                <RotateCcw className="size-3.5" strokeWidth={1.7} />
                Reset
              </Button>
            )}
          </div>
          )}

          {/* ——— the list ——— */}
          <div className="mt-4">
            {queueEmpty ? (
              <StartHere
                title="No change requests"
                description="When an agent changes work that others depend on, it waits here for your yes."
                starters={STARTERS}
              />
            ) : window.length === 0 ? (
              <EmptyState
                icon={SearchX}
                title="No change requests match"
                description="The current filters narrow the queue to zero. Loosen a filter to see the rest of the queue."
                className="py-12"
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => persist(DEFAULT_QUEUE_FILTERS)}
                    className="h-8 gap-1.5 text-[length:var(--t-12)]"
                  >
                    <RotateCcw className="size-3.5" strokeWidth={1.7} />
                    Reset filters
                  </Button>
                }
              />
            ) : (
              <div className="panel-surface divide-y divide-border/70 overflow-hidden rounded-xl">
                {window.map((cr) => (
                  <CrRow
                    key={cr.id}
                    cr={cr}
                    agent={agentById.get(cr.agentId)}
                    onOpen={setActiveChangeRequestId}
                  />
                ))}
              </div>
            )}
          </div>
        </PageBody>
      </PageScroll>

      {/* ——— sticky window summary ——— */}
      {stats.total > 0 && (
      <footer className="shrink-0 border-t border-border/60 bg-background px-4 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] sm:px-6">
        <div
          className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-2 gap-y-0.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground"
          aria-live="polite"
        >
          <span className="font-medium text-foreground/75">
            {stats.total} change {stats.total === 1 ? "request" : "requests"}
          </span>
          <span aria-hidden className="text-border">·</span>
          <span>{stats.approved} approved</span>
          <span aria-hidden className="text-border">·</span>
          <span>{stats.merged} merged</span>
          <span aria-hidden className="text-border">·</span>
          <span>{stats.open + stats.changesRequested} awaiting a person</span>
        </div>
      </footer>
      )}
    </div>
  );
}
