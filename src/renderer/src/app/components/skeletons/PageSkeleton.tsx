"use client";

import type { ReactNode } from "react";
import { useDelayedLoading } from "@/components/loaders/use-delayed-loading";
import { cn } from "@/lib/utils";

/* ============================================================================
   PageSkeleton — the screen's own shape, before its content.
   ----------------------------------------------------------------------------
   Each kind is measured from the real part it stands in for (same row height,
   gaps, face size and card padding), so nothing jumps when content lands. The
   light is one band crossing the whole shape at once, not a blink per bone.
   A load that finishes quickly shows nothing at all.
   ========================================================================= */

export type PageSkeletonKind = "lines" | "rows" | "cards" | "thread" | "list" | "tiles" | "page" | "page-cards" | "page-tiles" | "people" | "page-people" | "settings" | "home";

function Bone({ className }: { className?: string }) {
  return <span className={cn("si-bone block", className)} />;
}

/* uneven on purpose: real titles are not all one length */
const TITLE_WIDTHS = ["w-[46%]", "w-[62%]", "w-[38%]", "w-[54%]", "w-[70%]", "w-[42%]", "w-[58%]"];

/** The Sessions list: status, title, face and name, time. */
function Rows({ count = 7 }: { count?: number }) {
  return (
    <div className="surface-list">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex h-[49px] items-center gap-3 px-3">
          <span className="w-[84px] shrink-0">
            <Bone className="h-5 w-14 rounded-full" />
          </span>
          <Bone className={cn("h-3", TITLE_WIDTHS[i % TITLE_WIDTHS.length])} />
          <span className="ml-auto flex items-center gap-2">
            <Bone className="size-[18px] rounded-full" />
            <Bone className="h-3 w-20" />
            <Bone className="ml-3 h-3 w-10" />
          </span>
        </div>
      ))}
    </div>
  );
}

/** Agent and app cards: a face, a name, one line of what it does. */
function Cards({ count = 6 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="panel-surface flex flex-col gap-3 p-4">
          <div className="flex items-center gap-3">
            <Bone className="size-11 rounded-full" />
            <div className="flex-1 space-y-2">
              <Bone className={cn("h-3.5", i % 2 ? "w-24" : "w-32")} />
              <Bone className="h-3 w-full" />
            </div>
          </div>
          <Bone className="h-5 w-16 rounded-full" />
        </div>
      ))}
    </div>
  );
}

/** The roster: a big round face with a name and one line under it. */
function People({ count = 4 }: { count?: number }) {
  return (
    <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(190px,1fr))]">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex flex-col items-center gap-3 px-4 py-6">
          <Bone className="size-[104px] rounded-full" />
          <Bone className={cn("h-3.5", i % 2 ? "w-16" : "w-20")} />
          <Bone className="h-3 w-4/5" />
        </div>
      ))}
    </div>
  );
}

/** A narrow list beside a detail pane: face, two lines. */
function List({ count = 6 }: { count?: number }) {
  return (
    <div className="space-y-1">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-2.5 px-2 py-2">
          <Bone className="size-[30px] rounded-full" />
          <div className="flex-1 space-y-1.5">
            <Bone className={cn("h-3", TITLE_WIDTHS[i % TITLE_WIDTHS.length])} />
            <Bone className="h-2.5 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** A few lines of text, for a small panel or a file. */
function Lines() {
  return (
    <div className="space-y-2.5 py-1">
      <Bone className="h-3 w-[72%]" />
      <Bone className="h-3 w-[88%]" />
      <Bone className="h-3 w-[46%]" />
    </div>
  );
}

function Tiles() {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="panel-surface space-y-3 p-4">
          <Bone className="h-3 w-20" />
          <Bone className="h-6 w-14" />
        </div>
      ))}
    </div>
  );
}

/** A chat: its header, one question, one answer, the message box. */
function Thread() {
  return (
    <div className="flex h-full w-full flex-col">
      <div className="mx-auto flex h-14 w-full max-w-5xl shrink-0 items-center gap-3 px-5">
        <Bone className="size-[30px] rounded-full" />
        <div className="space-y-1.5">
          <Bone className="h-3.5 w-44" />
          <Bone className="h-2.5 w-24" />
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl flex-1 space-y-8 px-5 py-10">
        <Bone className="ml-auto h-11 w-3/5 rounded-[22px]" />
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Bone className="size-[18px] rounded-full" />
            <Bone className="h-3 w-20" />
          </div>
          <Bone className="h-3.5 w-[92%]" />
          <Bone className="h-3.5 w-[86%]" />
          <Bone className="h-3.5 w-[54%]" />
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl px-1 pb-9">
        <Bone className="h-[62px] rounded-[18px]" />
        <Bone className="mt-3 h-6 w-64" />
      </div>
    </div>
  );
}

/** A whole screen: heading, one line under it, then its rows. */
function Page({ body }: { body: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-6 pt-9">
      <div className="space-y-3">
        <Bone className="h-7 w-40" />
        <Bone className="h-3.5 w-80 max-w-full" />
      </div>
      <div className="flex gap-2">
        <Bone className="h-9 w-72 rounded-[var(--shape-control)]" />
        <Bone className="h-9 w-32 rounded-[var(--shape-control)]" />
      </div>
      {body}
    </div>
  );
}

/** Settings: its own list on the left, one card of rows on the right. */
function Settings() {
  return (
    <div className="panel-surface m-6 flex h-[calc(100%-3rem)] overflow-hidden">
      <div className="w-60 shrink-0 space-y-4 border-r border-border/50 p-5">
        <Bone className="h-4 w-28" />
        <Bone className="h-9 rounded-[var(--shape-control)]" />
        {TITLE_WIDTHS.map((width, i) => (
          <Bone key={i} className={cn("h-3", width)} />
        ))}
      </div>
      <div className="flex-1 space-y-5 p-8">
        <Bone className="h-6 w-32" />
        <Bone className="h-3.5 w-72 max-w-full" />
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center justify-between gap-6 py-2">
            <div className="flex-1 space-y-2">
              <Bone className="h-3.5 w-32" />
              <Bone className="h-3 w-3/5" />
            </div>
            <Bone className="h-9 w-36 rounded-[var(--shape-control)]" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Home: only the message box waits; the rest of the page is empty on purpose. */
function Home() {
  return (
    <div className="mx-auto flex h-full w-full max-w-3xl flex-col justify-end pb-9">
      <Bone className="h-[62px] rounded-[18px]" />
      <Bone className="mt-3 h-6 w-64" />
    </div>
  );
}

const SHAPES: Record<PageSkeletonKind, () => ReactNode> = {
  lines: () => <Lines />,
  rows: () => <Rows />,
  cards: () => <Cards />,
  list: () => <List />,
  tiles: () => <Tiles />,
  thread: () => <Thread />,
  page: () => <Page body={<Rows count={6} />} />,
  "page-cards": () => <Page body={<Cards />} />,
  people: () => <People />,
  "page-people": () => <Page body={<People />} />,
  "page-tiles": () => (
    <Page
      body={
        <div className="space-y-6">
          <Tiles />
          <Rows count={4} />
        </div>
      }
    />
  ),
  settings: () => <Settings />,
  home: () => <Home />,
};

const FULL_HEIGHT = new Set<PageSkeletonKind>(["thread", "page", "page-cards", "page-tiles", "settings", "home"]);

export interface PageSkeletonProps {
  kind: PageSkeletonKind;
  /** what is loading, for people who listen instead of look */
  label: string;
  className?: string;
}

export function PageSkeleton({ kind, label, className }: PageSkeletonProps) {
  const visible = useDelayedLoading(true, { delayMs: 160 });
  if (!visible) return null;
  return (
    <div
      role="status"
      className={cn("w-full animate-fade-in", FULL_HEIGHT.has(kind) && "h-full", className)}
    >
      <span className="sr-only">{label}…</span>
      <div aria-hidden className={cn("si-skeleton", FULL_HEIGHT.has(kind) && "h-full")}>
        {SHAPES[kind]()}
      </div>
    </div>
  );
}
