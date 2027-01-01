"use client";

import { create } from "zustand";
import {
  DEFAULT_QUICK_REACTIONS,
  DEFAULT_REACTION_SET,
  isReactionEmoji,
  REACTION_SET_LIMIT,
} from "@shared/reactionSet";
import { REACTION_QUICK_SLOTS, type ReactionSetView } from "@shared/types";

/* ============================================================================
   SESSION MODULE - the reaction library and quick row
   ----------------------------------------------------------------------------
   What the picker offers and what the agent's react tool may use. It lives in
   main (`reaction-set/state.json`); this store is the renderer's mirror: one
   read on mount (shared by every message row), then the whole arranged view
   saved after every change. A save the backend refuses keeps the previous view
   and hands the reason back - the UI never shows a change that did not persist.

   The quick row is the main row's five. Toggling a sixth reaction in replaces
   the last slot (the one rule the UI states in the editor), so the row is
   never longer than five and a promotion always lands somewhere visible.
   ========================================================================= */

export interface ReactionSetResult {
  ok: boolean;
  reason?: string;
}

interface ReactionSetState {
  /** the full library, in the profile's order */
  reactions: string[];
  /** the ordered five (or fewer) the main row shows */
  quick: string[];
  /** the bridge's answer (or the defaults fallback) is in */
  loaded: boolean;
  /** the profile can save: the bridge exposes the store */
  canEdit: boolean;
  /** read once; every later call is the cached answer */
  ensureLoaded: () => Promise<void>;
  /** add one emoji to the library (it is not promoted automatically) */
  add: (raw: string) => Promise<ReactionSetResult>;
  /** remove one emoji from the library and the quick row */
  removeFromLibrary: (emoji: string) => Promise<ReactionSetResult>;
  /** put one reaction into the quick row, or take it out (the toggle) */
  toggleQuick: (emoji: string) => Promise<ReactionSetResult>;
  /** move one quick-row reaction left/right */
  moveQuick: (emoji: string, delta: -1 | 1) => Promise<ReactionSetResult>;
  /** the owner's defaults for both rows */
  reset: () => Promise<ReactionSetResult>;
}

function defaults(): ReactionSetView {
  return {
    reactions: [...DEFAULT_REACTION_SET],
    quick: [...DEFAULT_QUICK_REACTIONS],
  };
}

function bridge() {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

function reasonOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : "the backend refused the change";
}

/* one read in flight, shared by every row that mounts at once */
let loading: Promise<void> | null = null;

export const useReactionSetStore = create<ReactionSetState>((set, get) => {
  /** save the arranged view; the backend's answer (sanitized) becomes the view */
  const commit = async (next: ReactionSetView): Promise<ReactionSetResult> => {
    const api = bridge();
    if (typeof api?.reactionSet?.save !== "function") {
      return { ok: false, reason: "the reaction bridge is unavailable in this window" };
    }
    try {
      const saved = await api.reactionSet.save(next);
      const view = saved && Array.isArray(saved.reactions) ? saved : defaults();
      set({
        reactions: view.reactions.length > 0 ? view.reactions : [...DEFAULT_REACTION_SET],
        quick: Array.isArray(view.quick) ? view.quick : [...DEFAULT_QUICK_REACTIONS],
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: reasonOf(err) };
    }
  };

  return {
    ...defaults(),
    loaded: false,
    canEdit: false,

    ensureLoaded: async () => {
      if (get().loaded) return;
      if (loading) return loading;
      const api = bridge();
      if (typeof api?.reactionSet?.get !== "function") {
        set({ ...defaults(), loaded: true, canEdit: false });
        return;
      }
      loading = api.reactionSet
        .get()
        .then((view) =>
          set({
            reactions:
              Array.isArray(view?.reactions) && view.reactions.length > 0
                ? view.reactions
                : [...DEFAULT_REACTION_SET],
            quick: Array.isArray(view?.quick) ? view.quick : [...DEFAULT_QUICK_REACTIONS],
            loaded: true,
            canEdit: typeof api.reactionSet?.save === "function",
          }),
        )
        .catch(() => set({ ...defaults(), loaded: true, canEdit: false }))
        .finally(() => {
          loading = null;
        });
      return loading;
    },

    add: async (raw) => {
      const emoji = raw.trim();
      if (!isReactionEmoji(emoji)) {
        return { ok: false, reason: "Use one emoji - a single character, no text." };
      }
      const { reactions, quick } = get();
      if (reactions.includes(emoji)) {
        return { ok: false, reason: "That emoji is already in the library." };
      }
      if (reactions.length >= REACTION_SET_LIMIT) {
        return { ok: false, reason: `The library is full (${REACTION_SET_LIMIT}). Remove one first.` };
      }
      return commit({ reactions: [...reactions, emoji], quick });
    },

    removeFromLibrary: async (emoji) => {
      const { reactions, quick } = get();
      const nextReactions = reactions.filter((entry) => entry !== emoji);
      if (nextReactions.length === reactions.length) {
        return { ok: false, reason: "That emoji is not in the library." };
      }
      if (nextReactions.length === 0) {
        return { ok: false, reason: "Keep at least one reaction." };
      }
      return commit({
        reactions: nextReactions,
        quick: quick.filter((entry) => entry !== emoji),
      });
    },

    toggleQuick: async (emoji) => {
      const { reactions, quick } = get();
      if (!reactions.includes(emoji)) {
        return { ok: false, reason: "That emoji is not in the library." };
      }
      if (quick.includes(emoji)) {
        return commit({ reactions, quick: quick.filter((entry) => entry !== emoji) });
      }
      /* a sixth pick replaces the last slot: the row is always the five */
      const next =
        quick.length < REACTION_QUICK_SLOTS
          ? [...quick, emoji]
          : [...quick.slice(0, REACTION_QUICK_SLOTS - 1), emoji];
      return commit({ reactions, quick: next });
    },

    moveQuick: async (emoji, delta) => {
      const quick = [...get().quick];
      const index = quick.indexOf(emoji);
      const target = index + delta;
      if (index === -1 || target < 0 || target >= quick.length) {
        return { ok: false, reason: "It cannot move further." };
      }
      [quick[index], quick[target]] = [quick[target]!, quick[index]!];
      return commit({ reactions: get().reactions, quick });
    },

    reset: async () => commit(defaults()),
  };
});

/** test/bridge scope: forget the mirror so the next mount reads again */
export function forgetReactionSet(): void {
  loading = null;
  useReactionSetStore.setState({ ...defaults(), loaded: false, canEdit: false });
}
