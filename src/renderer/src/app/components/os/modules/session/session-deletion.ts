"use client";

import { useChatHistoryStore } from "@/lib/stores/chat-history-store";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";

/* ============================================================================
   SESSION MODULE — one delete path
   ----------------------------------------------------------------------------
   The sidebar's row menu and the session header's menu both delete through
   here, so a session can never be deleted twice by two callers or left half
   deleted by one of them.

   The session-list store is the real path: it owns the optimistic local
   removal, the backend task delete (deleteTask IPC) and the boot-store update,
   rolling back with an honest error when the backend refuses. This helper adds
   only what the store cannot know:
     · stop a run in flight FIRST - a still-streaming task otherwise re-enters
       the Working tray from the live task overrides right after deletion;
     · clean up a task the boot snapshot never knew (a session created during
       this app run is not a "boot session", so the store treats it as local);
     · drop the persisted chat history under every id the session may use;
     · close the session when it is the one on screen.
   Every backend call is the same IPC the store uses - no second delete path.
   ========================================================================= */

export interface DeleteSessionTarget {
  /** the row/session id the list shows */
  id: string;
  /** the backend task behind it, when that differs (a live draft's task) */
  taskId?: string | null;
}

/** Every distinct id one session may live under (backend task first). */
export function deleteSessionIds(target: DeleteSessionTarget): string[] {
  const ids: string[] = [];
  for (const raw of [target.taskId, target.id]) {
    const id = raw?.trim();
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Delete a session everywhere it is known. Resolves once the backend stop has
 * settled; the store's own delete continues optimistically (it rolls back and
 * reports on failure by itself).
 */
export async function deleteSessionEverywhere(
  target: DeleteSessionTarget,
): Promise<void> {
  const ids = deleteSessionIds(target);
  if (ids.length === 0) return;
  const api = typeof window !== "undefined" ? window.selfimpulse : undefined;

  /* Stop before delete: the stop publishes a settled status for the task,
     and the deleted map (below) is what keeps it out of every list after. */
  for (const id of ids) {
    try {
      await api?.stopTask?.(id);
    } catch {
      /* not a running task, or not a task at all - delete still decides */
    }
  }

  const bootIds = new Set(useOsBoot.getState().data.sessions.map((s) => s.id));
  /* the one real path: local maps + backend delete + boot update */
  for (const id of ids) useSessionListStore.getState().deleteSession(id);

  /* a task created after boot is outside the store's backend delete; one
     best-effort call through the same IPC finishes the job (never for boot
     ids, which the store already deletes). Only the backend id is a task -
     an ephemeral session key is not. */
  const backendId = target.taskId?.trim() || target.id;
  if (backendId && !bootIds.has(backendId)) {
    try {
      await api?.deleteTask?.(backendId);
    } catch {
      /* a local-only thread has no backend task - nothing to delete */
    }
  }

  for (const id of ids) useChatHistoryStore.getState().deleteSession(id);

  const activeId = useSelfImpulse.getState().activeSessionId;
  if (activeId && ids.includes(activeId)) useSelfImpulse.getState().closeSession();
}
