"use client";

import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";

/* ============================================================================
   SELFIMPULSE — Milestones
   Small moments, kept: completions worth remembering are carved into the
   local record, newest first, twenty-four deep — a private ledger of
   things the system finished.
   ========================================================================= */

/** one commemorative entry — an id, the words, the moment it happened */
export interface Milestone {
  id: string;
  label: string;
  at: number;
}

const STORAGE_KEY = "selfimpulse.milestones.v1";
const MILESTONES_EVENT = "selfimpulse:milestones";
/** the ledger holds twenty-four lines; older entries yield theirs */
const LEDGER_CAP = 24;

/* ——— the cache — getSnapshot must hand back the same reference until
   the record truly changes, or React will loop; so the array is read
   once per change and held ——— */
let cache: Milestone[] | null = null;

function readMilestones(): Milestone[] {
  if (cache) return cache;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    cache = Array.isArray(parsed) ? (parsed as Milestone[]) : [];
  } catch {
    cache = [];
  }
  return cache;
}

/** forget the held array — the next snapshot reads fresh */
function invalidate(): void {
  cache = null;
}

/**
 * recordMilestone — imperative, callable from anywhere in the client
 * tree. Prepends `{ id, label, at }` to the local record (re-recording an
 * id refreshes it to the front), caps the ledger at 24, and notifies
 * every listening hook. Safe when storage is sealed or full.
 */
export function recordMilestone(id: string, label: string): void {
  if (typeof window === "undefined") return;
  try {
    const existing = readMilestones();
    const entry: Milestone = { id, label, at: Date.now() };
    const next = [entry, ...existing.filter((m) => m.id !== id)].slice(0, LEDGER_CAP);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    cache = next;
  } catch {
    /* storage sealed or full — the moment still happened, just unwritten */
    return;
  }
  try {
    window.dispatchEvent(new Event(MILESTONES_EVENT));
  } catch {
    /* no window, no ceremony */
  }
}

/* ——— the store — a window event for this tab, a storage event for the
   others; both funnel into the same snapshot ——— */
function subscribe(onStoreChange: () => void): () => void {
  const onLocal = () => {
    invalidate();
    onStoreChange();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      invalidate();
      onStoreChange();
    }
  };
  window.addEventListener(MILESTONES_EVENT, onLocal);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(MILESTONES_EVENT, onLocal);
    window.removeEventListener("storage", onStorage);
  };
}

const getSnapshot = (): Milestone[] => readMilestones();

/* the server has no ledger — hydration starts empty and fills in */
const EMPTY_LEDGER: Milestone[] = [];
const getServerSnapshot = (): Milestone[] => EMPTY_LEDGER;

/** the local record, newest first — re-renders whenever a milestone is
    carved here or in another tab */
export function useMilestones(): Milestone[] {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** a tiny commemorative inline mark — a dot, a word, and the date held
    in the title for whoever hovers */
export function MilestoneMark({
  label,
  at,
  className,
}: {
  label: string;
  at: number;
  className?: string;
}) {
  /* ISO date — deterministic, so server and client agree on it */
  const day = new Date(at).toISOString().slice(0, 10);
  return (
    <span
      title={day}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-[var(--shape-control)] border px-2 py-0.5",
        "text-[length:var(--t-11)] text-muted-foreground",
        className,
      )}
    >
      <span aria-hidden className="size-1 shrink-0 rounded-full bg-current text-primary" />
      {label}
    </span>
  );
}
