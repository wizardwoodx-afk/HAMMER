"use client";

import { create } from "zustand";
import { NAV_BY_MODULE } from "@/lib/nav";
import type { ModuleId } from "@/lib/types/selfimpulse";

/* ============================================================================
   SELFIMPULSE — Recents store
   The palette's memory of the operator's own paths: the last modules,
   sessions and agents they actually went to. Five entries deep, no
   duplicates, persisted across visits — the palette opens remembering.
   ========================================================================= */

const RECENTS_STORAGE_KEY = "selfimpulse.recents.v1";
const MAX_RECENTS = 5;

export type RecentKind = "module" | "session" | "agent" | "action";

export interface RecentEntry {
  kind: RecentKind;
  /** the subject's id — the palette resolves it back to a live row on open */
  id: string;
  label: string;
  hint?: string;
  at: number;
}

interface RecentsState {
  recent: RecentEntry[];
  record: (entry: Omit<RecentEntry, "at">) => void;
  clear: () => void;
}

/** The memory starts empty: a row under "Recent" must be a place the
    operator actually went, never a first-run suggestion wearing that label. */
function loadRecents(): RecentEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RECENTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecentEntry[];
    return Array.isArray(parsed) ? parsed.filter((e) => e && e.kind && e.id).slice(0, MAX_RECENTS) : [];
  } catch {
    return [];
  }
}

function persist(recents: RecentEntry[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(RECENTS_STORAGE_KEY, JSON.stringify(recents));
  } catch {
    /* storage unavailable — the memory lives for the session only */
  }
}

export const useRecents = create<RecentsState>((set, get) => ({
  recent: loadRecents(),

  record: (entry) => {
    const current = get().recent;
    /* Already the freshest entry? Recording again would only mint a new
       array + persist — and belt-and-braces against a caller that tells
       the same visit twice in one commit (the pane-focus bridge can),
       which used to feed a setState-during-commit loop. The memory is
       already correct: it is first, which is all recency means here. */
    const head = current[0];
    if (head && head.kind === entry.kind && head.id === entry.id) return;
    /* the newest touch goes first; an older touch of the same thing leaves */
    const next = [
      { ...entry, at: Date.now() },
      ...current.filter((e) => !(e.kind === entry.kind && e.id === entry.id)),
    ].slice(0, MAX_RECENTS);
    set({ recent: next });
    persist(next);
  },

  clear: () => {
    set({ recent: [] });
    persist([]);
  },
}));

/** The one-line shorthand the whole app uses: "I went there." The id is
    stored in the palette's own row vocabulary (nav-<module>) so the
    palette resolves the memory back into a live row — never a dead one. */
export function recordModuleVisit(id: ModuleId, label?: string, hint?: string) {
  useRecents.getState().record({
    kind: "module",
    id: `nav-${id}`,
    label: label ?? NAV_BY_MODULE[id]?.label ?? id.charAt(0).toUpperCase() + id.slice(1),
    hint,
  });
}
