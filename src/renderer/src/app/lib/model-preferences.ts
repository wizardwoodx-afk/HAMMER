import { useSyncExternalStore } from "react";
import {
  normalizeThinkingEffort,
  type ThinkingEffortLevel,
} from "@shared/modelCatalog";

/* ============================================================================
   MODEL PREFERENCES — the workspace's own opinions about models
   ----------------------------------------------------------------------------
   The desktop settings store model ids and the default route, nothing more.
   Favorites, thinking, thinking effort, the context cap and picker visibility
   are operator preferences, not provider facts, so they live here — in ONE
   localStorage key the whole renderer shares. The composer model picker writes
   favorites and effort and reads the rest; the models settings panel writes
   visibility, thinking, effort and the cap. Nothing in the frozen stores or
   the IPC surface changes: this is client-side truth only, and it degrades to
   an empty preference set when storage is unavailable.
   ========================================================================= */

/** how hard a reasoning model should think on a turn (the shared vocabulary) */
export type ModelEffort = ThinkingEffortLevel;

export interface ModelPreferencesState {
  /** pinned models, "providerId::model" keys, in pin order */
  favorites: string[];
  /** "providerId::model" key → chosen effort (omitted = the default) */
  effort: Record<string, ModelEffort>;
  /** models hidden from every picker (visibility switch, settings → models) */
  hidden: string[];
  /** "providerId::model" key → false when thinking is switched off (omitted = on) */
  thinking: Record<string, boolean>;
  /** "providerId::model" key → context cap in tokens (omitted = no cap) */
  contextCap: Record<string, number>;
  /** recently picked models, newest first, "providerId::model" keys */
  recent: string[];
}

/** the one persistence key — deliberately NEW, never a frozen store's */
const STORAGE_KEY = "selfimpulse:model-preferences:v1";

/** the effort a model gets when nothing was chosen for it (the Default row) */
export const DEFAULT_EFFORT: ModelEffort = "default";

/** how many recently picked models the picker's Recent section remembers */
export const RECENT_LIMIT = 5;

/** the stable identity of one model across pickers and settings */
export function modelPrefKey(providerId: string, model: string): string {
  return `${providerId}::${model}`;
}

const EMPTY: ModelPreferencesState = {
  favorites: [],
  effort: {},
  hidden: [],
  thinking: {},
  contextCap: {},
  recent: [],
};

/** the context caps the workspace offers, in tokens */
export const CONTEXT_CAP_STOPS = [200_000, 400_000, 1_000_000] as const;

function sanitize(raw: unknown): ModelPreferencesState {
  if (typeof raw !== "object" || raw === null) return EMPTY;
  const source = raw as Partial<Record<keyof ModelPreferencesState, unknown>>;
  const stringKeys = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  const effort: Record<string, ModelEffort> = {};
  if (typeof source.effort === "object" && source.effort !== null) {
    for (const [key, value] of Object.entries(source.effort)) {
      if (typeof value !== "string") continue;
      /* old spellings map onto the nearest rung; Default is the absence of an
         override, so it is never persisted as one */
      const level = normalizeThinkingEffort(value);
      if (level !== "default") effort[key] = level;
    }
  }
  const thinking: Record<string, boolean> = {};
  if (typeof source.thinking === "object" && source.thinking !== null) {
    for (const [key, value] of Object.entries(source.thinking)) {
      if (value === false) thinking[key] = false;
    }
  }
  const contextCap: Record<string, number> = {};
  if (typeof source.contextCap === "object" && source.contextCap !== null) {
    for (const [key, value] of Object.entries(source.contextCap)) {
      if (typeof value === "number" && (CONTEXT_CAP_STOPS as readonly number[]).includes(value)) {
        contextCap[key] = value;
      }
    }
  }
  return {
    favorites: stringKeys(source.favorites),
    effort,
    hidden: stringKeys(source.hidden),
    thinking,
    contextCap,
    recent: stringKeys(source.recent).slice(0, RECENT_LIMIT),
  };
}

function load(): ModelPreferencesState {
  try {
    const raw =
      typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
    return raw ? sanitize(JSON.parse(raw)) : EMPTY;
  } catch {
    return EMPTY;
  }
}

let cache: ModelPreferencesState = load();
const listeners = new Set<() => void>();

function commit(next: ModelPreferencesState): void {
  cache = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* storage full or unavailable — the in-memory truth still stands */
  }
  for (const listener of listeners) listener();
}

export function readModelPreferences(): ModelPreferencesState {
  return cache;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useModelPreferences(): ModelPreferencesState {
  return useSyncExternalStore(subscribe, readModelPreferences, readModelPreferences);
}

/* ——— favorites ——— */

export function isFavorite(prefs: ModelPreferencesState, key: string): boolean {
  return prefs.favorites.includes(key);
}

/** pin and unpin in place — order is the operator's pin order */
export function toggleFavorite(key: string): void {
  const favorites = cache.favorites.includes(key)
    ? cache.favorites.filter((item) => item !== key)
    : [...cache.favorites, key];
  commit({ ...cache, favorites });
}

/* ——— recently picked models (the picker's Recent section) ——— */

/** Move a pick to the front; the list is deduped and capped. */
export function recordRecentModel(key: string): void {
  if (!key) return;
  const recent = [key, ...cache.recent.filter((item) => item !== key)].slice(
    0,
    RECENT_LIMIT,
  );
  commit({ ...cache, recent });
}

export function clearRecentModels(): void {
  commit({ ...cache, recent: [] });
}

/* ——— thinking effort ——— */

/** the chosen rung, or Default when nothing was chosen */
export function effortFor(prefs: ModelPreferencesState, key: string): ModelEffort {
  return normalizeThinkingEffort(prefs.effort[key]);
}

/** the six-rung view of a stored effort (legacy spellings map to the nearest) */
export function effortLevel(effort: ModelEffort): ThinkingEffortLevel {
  return normalizeThinkingEffort(effort);
}

/**
 * Writes one rung. `null` and `"default"` clear the override so the model's
 * own effort applies again.
 */
export function setModelEffort(
  key: string,
  effort: ModelEffort | ThinkingEffortLevel | null,
): void {
  const next = { ...cache.effort };
  const level = effort === null ? "default" : normalizeThinkingEffort(effort);
  if (level === "default") delete next[key];
  else next[key] = level;
  commit({ ...cache, effort: next });
}

/* ——— visibility (settings → models is the single source of truth) ——— */

export function isModelHidden(prefs: ModelPreferencesState, key: string): boolean {
  return prefs.hidden.includes(key);
}

export function toggleModelHidden(key: string): void {
  const hidden = cache.hidden.includes(key)
    ? cache.hidden.filter((item) => item !== key)
    : [...cache.hidden, key];
  commit({ ...cache, hidden });
}

/* ——— thinking (the switch the picker's effort pane obeys) ——— */

export function isThinkingOn(prefs: ModelPreferencesState, key: string): boolean {
  return prefs.thinking[key] !== false;
}

/** true (the default) clears the override instead of storing it */
export function setModelThinking(key: string, on: boolean): void {
  const thinking = { ...cache.thinking };
  if (on) delete thinking[key];
  else thinking[key] = false;
  commit({ ...cache, thinking });
}

/* ——— context cap (how much of a model's window this workspace allows) ——— */

export function contextCapFor(prefs: ModelPreferencesState, key: string): number | undefined {
  return prefs.contextCap[key];
}

/** null, or the largest stop, clears the cap */
export function setContextCap(key: string, tokens: number | null): void {
  const contextCap = { ...cache.contextCap };
  if (tokens === null || tokens === CONTEXT_CAP_STOPS[CONTEXT_CAP_STOPS.length - 1]) {
    delete contextCap[key];
  } else {
    contextCap[key] = tokens;
  }
  commit({ ...cache, contextCap });
}

/** the window a picker row should advertise: the cap when it bites, else the model's own */
export function effectiveWindow(reported: number, cap: number | undefined): number {
  if (cap === undefined) return reported;
  if (reported <= 0) return cap;
  return Math.min(reported, cap);
}
