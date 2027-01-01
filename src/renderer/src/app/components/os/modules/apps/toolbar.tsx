"use client";

/* ============================================================================
   APPS — Toolbar
   ----------------------------------------------------------------------------
   The registry's filter rail: query / status / framework / sort. Filter state
   lives in the module root (module-scope memory + useState) so it survives the
   module's remounts; this component is a pure function of the props.
   ========================================================================= */

import { RotateCcw, Search } from '@/components/ui/icons';
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import type { AppStatus } from "@/lib/types/selfimpulse";
import { FRAMEWORK_OPTIONS, SORT_OPTIONS, STATUS_OPTIONS, type AppFramework, type AppSortMode } from "./shared";
import { cn } from "@/lib/utils";

/* ——— filter shape (owned by the module root) ——— */

export interface AppFilters {
  query: string;
  status: AppStatus | "all";
  framework: AppFramework | "all";
  sort: AppSortMode;
}

export const DEFAULT_APP_FILTERS: AppFilters = {
  query: "",
  status: "all",
  framework: "all",
  sort: "name",
};

/** Shared trigger look — capsule pills, 12.5px text, h-9 across the rail. */
const triggerClass = "h-9 rounded-[var(--shape-control)] text-[length:var(--t-13)] gap-1.5";

export function AppsToolbar({
  filters,
  onChange,
  onReset,
  frameworksInUse,
}: {
  filters: AppFilters;
  onChange: (patch: Partial<AppFilters>) => void;
  onReset: () => void;
  /** frameworks actually present in the registry — the select stays honest */
  frameworksInUse: Set<AppFramework>;
}) {
  const hasActiveFilters =
    filters.query.trim() !== "" ||
    filters.status !== "all" ||
    filters.framework !== "all" ||
    filters.sort !== DEFAULT_APP_FILTERS.sort;

  return (
    <div
      role="search"
      aria-label="App filters"
      className="flex flex-wrap items-center gap-2"
    >
      {/* query */}
      <div className="relative min-w-0 flex-1 basis-52 sm:max-w-72">
        <Search
          aria-hidden
          className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
          strokeWidth={1.7}
        />
        <Input
          value={filters.query}
          onChange={(e) => onChange({ query: e.target.value })}
          placeholder="Search apps, urls, agents, repos…"
          aria-label="Search apps"
          className="h-9 rounded-[var(--shape-control)] border-border bg-card pl-8 text-[length:var(--t-13)] placeholder:text-muted-foreground"
        />
      </div>

      {/* status */}
      <Select
        value={filters.status}
        onValueChange={(v) => onChange({ status: v as AppStatus | "all" })}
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

      {/* framework */}
      <Select
        value={filters.framework}
        onValueChange={(v) => onChange({ framework: v as AppFramework | "all" })}
      >
        <SelectTrigger aria-label="Filter by framework" className={cn(triggerClass, "w-[9.75rem]")}>
          <SelectValue placeholder="Framework" />
        </SelectTrigger>
        <SelectContent className="rounded-xl">
          <SelectItem value="all" className="text-[length:var(--t-13)]">
            All frameworks
          </SelectItem>
          {FRAMEWORK_OPTIONS.filter((o) => frameworksInUse.has(o.value)).map((o) => (
            <SelectItem key={o.value} value={o.value} className="text-[length:var(--t-13)]">
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {/* sort */}
      <Select
        value={filters.sort}
        onValueChange={(v) => onChange({ sort: v as AppSortMode })}
      >
        <SelectTrigger aria-label="Sort apps" className={cn(triggerClass, "w-[11.5rem]")}>
          <SelectValue placeholder="Sort" />
        </SelectTrigger>
        <SelectContent className="rounded-xl">
          {SORT_OPTIONS.map((o) => (
            <SelectItem key={o.value} value={o.value} className="text-[length:var(--t-13)]">
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {/* reset — only when a real filter is narrowing or reordering the window */}
      {hasActiveFilters && (
        <Button
          variant="ghost"
          size="sm"
          onClick={onReset}
          aria-label="Reset all app filters"
          className="h-9 gap-1.5 px-3 text-[length:var(--t-12)] text-muted-foreground transition duration-200 ease-out hover:text-foreground active:scale-[0.97]"
        >
          <RotateCcw className="size-3.5" strokeWidth={1.7} />
          Reset
        </Button>
      )}
    </div>
  );
}
