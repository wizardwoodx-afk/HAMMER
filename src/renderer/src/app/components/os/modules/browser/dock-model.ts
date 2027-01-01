/* ============================================================================
   BROWSER dock — pure model
   ----------------------------------------------------------------------------
   The decisions the dock chrome makes without touching a bridge or the DOM:
   which entries the workspace tree shows under a filter, whether a folder's
   children render, which window is the browser's own pane, and whether that
   pane is docked to the right half. Kept here so they are unit-testable.
   ========================================================================= */

import type { ExplorerEntry } from "@shared/types";
import { normalizeAddress, SEARCH_PAGE_URL } from "@shared/browserAddress";

/** One loaded directory in the workspace tree. */
export interface DirSnapshot {
  entries: ExplorerEntry[] | null;
  loading?: boolean;
  error?: string | null;
}

/** Case-insensitive name filter; an empty query matches everything. */
export function matchesQuery(name: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || name.toLowerCase().includes(q);
}

/**
 * Does this entry, or any loaded descendant of it, match the filter?
 * Unloaded folders cannot vouch for their children, so they only match
 * by their own name.
 */
export function subtreeMatches(
  entry: ExplorerEntry,
  query: string,
  dirs: Record<string, DirSnapshot>,
): boolean {
  if (matchesQuery(entry.name, query)) return true;
  if (entry.kind !== "directory") return false;
  const children = dirs[entry.relPath]?.entries;
  if (!children) return false;
  return children.some((child) => subtreeMatches(child, query, dirs));
}

/** Entries that survive the filter (a folder stays when a loaded child matches). */
export function visibleEntries(
  entries: ExplorerEntry[],
  query: string,
  dirs: Record<string, DirSnapshot>,
): ExplorerEntry[] {
  if (!query.trim()) return entries;
  return entries.filter((entry) => subtreeMatches(entry, query, dirs));
}

/**
 * Should a folder's children render? Yes when it is expanded, and also while
 * a filter is active and the folder holds a matching loaded descendant
 * (the tree opens itself to reveal the hits). A folder that is loading or
 * failed still counts as open, so its skeleton or retry row can show.
 */
export function childrenVisible(
  entry: ExplorerEntry,
  expanded: ReadonlySet<string>,
  query: string,
  dirs: Record<string, DirSnapshot>,
): boolean {
  if (entry.kind !== "directory") return false;
  const snapshot = dirs[entry.relPath];
  if (!snapshot) return false;
  if (query.trim() && subtreeMatches(entry, query, dirs)) return true;
  return expanded.has(entry.relPath);
}

/** The browser's own pane in the windows store, if one is open. */
export function browserPaneOf<T extends { moduleId: string }>(
  windows: readonly T[],
): T | null {
  return windows.find((w) => w.moduleId === "browser") ?? null;
}

/** Is this pane docked to the right half of the canvas (not full-bleed)? */
export function isDockedRight(
  pane: { x: number; w: number; kind: string },
  canvas: { w: number },
): boolean {
  if (pane.kind !== "normal") return false;
  return pane.x > 0 && pane.w <= canvas.w / 2 + 12;
}

/* ============================================================================
   The dock's own start surface
   ----------------------------------------------------------------------------
   A fresh tab is OUR page: the wordmark, one search field, and quick sites.
   It is never a third-party portal. A search phrase never becomes another
   product's branded search URL either: the phrase runs through the built-in
   keyless search cascade and its text-only results render here, in the dock.
   ========================================================================= */

/** What a fresh tab shows before anything is loaded. */
export interface StartSurface {
  kind: "new-tab";
  title: string;
  searchPlaceholder: string;
}

export const START_SURFACE: StartSurface = {
  kind: "new-tab",
  title: "New tab",
  searchPlaceholder: "Search or enter a web address",
};

/** What committing an address-bar value means in the dock. */
export type AddressIntent =
  | { kind: "navigate"; url: string }
  | { kind: "search"; query: string }
  | { kind: "error"; error: string };

/**
 * Decide what committing `raw` means. The shared omnibox rule still owns the
 * host-versus-phrase question; its search outcome is then claimed for our own
 * cascade. The branded search URL the rule builds is only an internal marker
 * here - the dock never loads it.
 */
export function addressIntent(raw: string): AddressIntent {
  const check = normalizeAddress(raw);
  if ("error" in check) return { kind: "error", error: check.error };
  if (check.url.startsWith(SEARCH_PAGE_URL)) {
    return { kind: "search", query: raw.trim().replace(/\s+/g, " ") };
  }
  return { kind: "navigate", url: check.url };
}
