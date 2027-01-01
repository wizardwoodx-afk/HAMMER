"use client";

import { create } from "zustand";
import type { ReactionAuthor, Task } from "@shared/types";

/* ============================================================================
   SESSION MODULE - message reactions
   ----------------------------------------------------------------------------
   The reactions the task record actually holds, mirrored for the thread.

   Turns are a stream-shaped model and do not carry reactions, so this store
   is filled from the one place that owns them: the Task record. A full task
   read (on mount of a settled message row, shared per task) or the task the
   react bridge returns after a toggle hydrates it; every message row then
   reads its own entry by backend message id. Nothing is invented locally -
   an emoji shows only once the backend has recorded it.
   ========================================================================= */

interface MessageReactionsState {
  /** backend message id → the emoji persisted on it, in the stored order */
  reactions: Record<string, string[]>;
  /** backend message id → emoji → who set it */
  authors: Record<string, Record<string, ReactionAuthor>>;
  /** replace the mirror with one task record's reaction rows */
  hydrate: (task: Task) => void;
  /** drop everything (tests, or leaving the thread) */
  forget: () => void;
}

export const useMessageReactionsStore = create<MessageReactionsState>((set) => ({
  reactions: {},
  authors: {},
  hydrate: (task) => {
    epoch += 1;
    const reactions: Record<string, string[]> = {};
    const authors: Record<string, Record<string, ReactionAuthor>> = {};
    for (const message of task.messages ?? []) {
      if (message.reactions?.length) reactions[message.id] = [...message.reactions];
      if (message.reactionAuthors) authors[message.id] = { ...message.reactionAuthors };
    }
    set({ reactions, authors });
  },
  forget: () => {
    epoch += 1;
    set({ reactions: {}, authors: {} });
  },
}));

/* Bumped by every hydrate: a slow task read that started before a newer
   answer (a reaction toggle's own response) must not overwrite it. */
let epoch = 0;

/* One backend read per task at a time: every message row that settles at once
   shares it instead of firing a getTask each. */
const inFlight = new Map<string, Promise<void>>();

/**
 * Read the task's persisted reactions into the store. Resolves quietly when
 * the bridge is absent or the read fails - reactions are metadata, never a
 * correctness input, so a failed read only leaves the last known state.
 */
export function refreshMessageReactions(taskId: string): Promise<void> {
  const running = inFlight.get(taskId);
  if (running) return running;
  const api = typeof window === "undefined" ? undefined : window.selfimpulse;
  if (!api?.getTask) return Promise.resolve();
  const startedAt = epoch;
  const request = api
    .getTask(taskId)
    .then((task) => {
      /* a toggle answered while this read was in flight: its row is newer */
      if (task && epoch === startedAt) useMessageReactionsStore.getState().hydrate(task);
    })
    .catch(() => undefined)
    .finally(() => inFlight.delete(taskId));
  inFlight.set(taskId, request);
  return request;
}
