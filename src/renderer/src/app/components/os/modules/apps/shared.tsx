"use client";

/* ============================================================================
   APPS module — shared vocabulary
   ----------------------------------------------------------------------------
   Local primitives and pure helpers used across the apps module: the status
   accent ramp (the 2px top strip every card wears), framework vocabulary,
   size/URL formatting, and the fuzzy change-request matcher behind the
   detail view's change history. Nothing here reaches outside the module's
   own folder.
   ========================================================================= */

import type { AppStatus, OsApp, OsChangeRequest } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";

/* ————————————————————————————————————————————————————————
   Status vocabulary
   ———————————————————————————————————————————————————————— */

export const STATUS_OPTIONS: { value: AppStatus; label: string }[] = [
  { value: "running", label: "Running" },
  { value: "building", label: "Building" },
  { value: "stopped", label: "Stopped" },
  { value: "failed", label: "Failed" },
  { value: "draft", label: "Draft" },
];

/**
 * The 2px top accent strip every card wears — token color by status.
 * running/building earn the one blue accent; stopped/failed/draft speak
 * in the neutral/destructive registers the shell already defines.
 */
export const STATUS_ACCENT: Record<AppStatus, string> = {
  running: "bg-ring",
  building: "bg-ring",
  stopped: "bg-muted-foreground/40",
  failed: "bg-destructive",
  draft: "bg-muted-foreground/25",
};

/** Statuses that carry the pulse — only work-in-flight pulses. */
export function statusPulses(status: AppStatus): boolean {
  return status === "building";
}

/* ————————————————————————————————————————————————————————
   Framework vocabulary
   ———————————————————————————————————————————————————————— */

export type AppFramework = OsApp["framework"];

export const FRAMEWORK_OPTIONS: { value: AppFramework; label: string }[] = [
  { value: "next", label: "Next.js" },
  { value: "react", label: "React" },
  { value: "static", label: "Static" },
  { value: "streamlit", label: "Streamlit" },
  { value: "fastapi", label: "FastAPI" },
  { value: "bun", label: "Bun" },
];

const FRAMEWORK_LABELS: Record<AppFramework, string> = {
  next: "Next.js",
  react: "React",
  static: "Static",
  streamlit: "Streamlit",
  fastapi: "FastAPI",
  bun: "Bun",
};

export function frameworkLabel(framework: AppFramework): string {
  return FRAMEWORK_LABELS[framework] ?? framework;
}

/* ————————————————————————————————————————————————————————
   Sort vocabulary
   ———————————————————————————————————————————————————————— */

export type AppSortMode = "name" | "deployed" | "requests";

export const SORT_OPTIONS: { value: AppSortMode; label: string }[] = [
  { value: "name", label: "Sort · name" },
  { value: "deployed", label: "Sort · last deployed" },
  { value: "requests", label: "Sort · recent requests" },
];

/* ————————————————————————————————————————————————————————
   Formatting helpers
   ———————————————————————————————————————————————————————— */

/** sizeKb → "2.8 MB" / "340 KB" — the registry's own unit is kilobytes. */
export function formatKb(sizeKb: number): string {
  if (sizeKb >= 1024) return `${(sizeKb / 1024).toFixed(1)} MB`;
  return `${sizeKb} KB`;
}

/** buildSeconds → "84s" / "2m 5s" — build times read best as one glance. */
export function formatBuildSeconds(seconds: number): string {
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${seconds}s`;
}

/** The host of an app url — "revenue-dashboard.acme.internal". */
export function appHost(app: OsApp): string {
  return app.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

/* ————————————————————————————————————————————————————————
   Fuzzy change-request matcher
   ———————————————————————————————————————————————————————— */

/** Normalized text: lowercase, single hyphen-separated tokens. */
function normalize(text: string): string {
  return text.toLowerCase().trim();
}

/**
 * Does this change request reference this app? Honest fuzzy match over the
 * CR's title + summary against the app's name, slug (from repoPath) and
 * full repo path. A CR references the app when:
 *   · it mentions the repo path or the slug verbatim, or
 *   · it mentions the app name verbatim, or
 *   · it mentions at least two significant (≥4 chars) name words.
 */
export function changeRequestReferences(cr: OsChangeRequest, app: OsApp): boolean {
  const hay = normalize(`${cr.title} ${cr.summary}`);

  const repo = normalize(app.repoPath);
  const slug = normalize(app.repoPath.split("/").pop() ?? "");
  const name = normalize(app.name);

  if (repo && hay.includes(repo)) return true;
  if (slug && hay.includes(slug)) return true;
  if (name && hay.includes(name)) return true;

  const words = app.name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4);
  if (words.length === 0) return false;

  let hits = 0;
  for (const w of words) {
    if (hay.includes(w)) hits++;
  }
  return words.length === 1 ? hits >= 1 : hits >= 2;
}

/** Up to `limit` change requests that reference the app, newest first. */
export function changeRequestsForApp(
  changeRequests: OsChangeRequest[],
  app: OsApp,
  limit = 5,
): OsChangeRequest[] {
  return changeRequests
    .filter((cr) => changeRequestReferences(cr, app))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
}

/* ————————————————————————————————————————————————————————
   Mono chip — ports, commits, cron, urls
   ———————————————————————————————————————————————————————— */

export function MonoChip({
  children,
  className,
  tone = "default",
}: {
  children: React.ReactNode;
  className?: string;
  tone?: "default" | "accent";
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center truncate rounded-[var(--shape-control)] border px-2 py-0.5 font-mono text-[length:var(--t-11)] font-medium",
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

/* ————————————————————————————————————————————————————————
   Metadata fragment — the 11px meta row under a page title
   ———————————————————————————————————————————————————————— */

export function MetaItem({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-[length:var(--t-11)] font-medium tabular-nums tracking-wide text-muted-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Uppercase 10.5px tracking label — section micro-labels. */
export function MicroLabel({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <p
      className={cn(
        "text-[length:var(--t-11)] font-medium text-muted-foreground",
        className,
      )}
    >
      {children}
    </p>
  );
}
