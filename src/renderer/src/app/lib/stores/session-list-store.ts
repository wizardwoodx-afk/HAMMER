"use client";

import { create } from "zustand";
import { toast } from "@/lib/orbit-toast";
import { useOsBoot } from "@/lib/stores/os-boot-store";

/* ============================================================================
   SELFIMPULSE — Session list store
   ----------------------------------------------------------------------------
   The operator's edits over the live session list: renames and deletions made
   in the chat rail and reflected everywhere a session appears. Renames and
   deletes of real tasks persist through the task bridge (updateTask /
   deleteTask) and the boot store is updated in place; the local maps stay as
   the optimistic view, and roll back if the backend refuses. Sessions that
   are not tasks on disk (composer-only threads) are local-only by nature.

   Pins and unread flags ride along the same way: the operator's explicit
   pin is the local `pinned` map (persisted under a `selfimpulse:` key like
   the sidebar's archived set, guarded so missing/denied storage degrades
   to the in-memory map), synced to the backend task pin for real tasks
   with the same optimistic-set-then-rollback shape as a rename. Unread is
   local-only — no backend field owns it — and opening a session clears it.
   ========================================================================= */

const PINNED_SESSIONS_KEY = "selfimpulse:pinned-sessions";
const UNREAD_SESSIONS_KEY = "selfimpulse:unread-sessions";
const SESSION_LIST_TAB_KEY = "selfimpulse:session-list-tab";

/** The sidebar list's filter: every session, or only the unread ones. */
export type SessionListTab = "all" | "unread";

function loadListTab(): SessionListTab {
  try {
    return localStorage.getItem(SESSION_LIST_TAB_KEY) === "unread" ? "unread" : "all";
  } catch {
    return "all";
  }
}

function saveListTab(tab: SessionListTab): void {
  try {
    localStorage.setItem(SESSION_LIST_TAB_KEY, tab);
  } catch {
    /* storage unavailable — the in-memory tab still applies */
  }
}

/** A persisted id → boolean map, read defensively (never invented entries). */
function loadBoolMap(key: string): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (typeof value === "boolean") out[id] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function saveBoolMap(key: string, map: Record<string, boolean>): void {
  try {
    localStorage.setItem(key, JSON.stringify(map));
  } catch {
    /* storage unavailable — the in-memory map still applies for the session */
  }
}

interface SessionListState {
  /** session id → the operator's title (shown everywhere the rail's title is) */
  renames: Record<string, string>;
  /** session ids the operator removed (filtered from every rail group) */
  deleted: Record<string, true>;
  /** session id → the operator's explicit pin (overrides the boot `starred`) */
  pinned: Record<string, boolean>;
  /** session id → whether the operator marked it unread (local-only) */
  unread: Record<string, boolean>;
  /** the sidebar list's current filter tab (persisted locally) */
  sessionListTab: SessionListTab;
  /** set or replace a session's title */
  renameSession: (id: string, title: string) => void;
  /** remove a session from the rail (and from disk when it is a task) */
  deleteSession: (id: string) => void;
  /** pin/unpin a session; `value` pins to that state instead of flipping */
  togglePin: (id: string, value?: boolean) => void;
  /** mark a session unread/read; `value` sets that state instead of flipping */
  toggleUnread: (id: string, value?: boolean) => void;
  /** switch the sidebar list between All and Unread */
  setSessionListTab: (tab: SessionListTab) => void;
}

function bridge() {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

function isBootSession(id: string): boolean {
  return useOsBoot.getState().data.sessions.some((s) => s.id === id);
}

function bootStarred(id: string): boolean {
  return (
    useOsBoot.getState().data.sessions.find((s) => s.id === id)?.starred ?? false
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "the backend rejected the request";
}

export const useSessionListStore = create<SessionListState>((set, get) => ({
  renames: {},
  deleted: {},
  pinned: loadBoolMap(PINNED_SESSIONS_KEY),
  unread: loadBoolMap(UNREAD_SESSIONS_KEY),
  sessionListTab: loadListTab(),

  renameSession: (id, title) => {
    const clean = title.trim();
    if (!clean) return;
    set((s) => ({ renames: { ...s.renames, [id]: clean } }));

    const api = bridge();
    if (!api || typeof api.updateTask !== "function" || !isBootSession(id)) return;

    void api
      .updateTask({ taskId: id, title: clean })
      .then(() => {
        useOsBoot.setState((s) => ({
          data: {
            ...s.data,
            sessions: s.data.sessions.map((x) =>
              x.id === id ? { ...x, title: clean } : x,
            ),
          },
        }));
      })
      .catch((err: unknown) => {
        set((s) => {
          const next = { ...s.renames };
          delete next[id];
          return { renames: next };
        });
        toast.error("Rename did not persist", { description: errorMessage(err) });
      });
  },

  deleteSession: (id) => {
    const commit = () => {
      set((s) => {
        const pinned = { ...s.pinned };
        delete pinned[id];
        const unread = { ...s.unread };
        delete unread[id];
        return {
          deleted: { ...s.deleted, [id]: true },
          pinned,
          unread,
        };
      });
      saveBoolMap(PINNED_SESSIONS_KEY, get().pinned);
      saveBoolMap(UNREAD_SESSIONS_KEY, get().unread);
      useOsBoot.setState((s) => ({
        data: {
          ...s.data,
          sessions: s.data.sessions.filter((x) => x.id !== id),
        },
      }));
    };

    const api = bridge();
    if (!api || typeof api.deleteTask !== "function" || !isBootSession(id)) {
      commit();
      return;
    }

    void api
      .deleteTask(id)
      .then(commit)
      .catch((err: unknown) => {
        toast.error("Delete failed", { description: errorMessage(err) });
      });
  },

  togglePin: (id, value) => {
    const prevExplicit = get().pinned[id];
    const next = value ?? !(prevExplicit ?? bootStarred(id));
    set((s) => ({ pinned: { ...s.pinned, [id]: next } }));
    saveBoolMap(PINNED_SESSIONS_KEY, get().pinned);

    const api = bridge();
    if (!api || typeof api.setTaskPinned !== "function" || !isBootSession(id)) return;

    void api
      .setTaskPinned(id, next)
      .then(() => {
        useOsBoot.setState((s) => ({
          data: {
            ...s.data,
            sessions: s.data.sessions.map((x) =>
              x.id === id ? { ...x, starred: next } : x,
            ),
          },
        }));
      })
      .catch((err: unknown) => {
        set((s) => {
          const pinned = { ...s.pinned };
          if (prevExplicit === undefined) delete pinned[id];
          else pinned[id] = prevExplicit;
          return { pinned };
        });
        saveBoolMap(PINNED_SESSIONS_KEY, get().pinned);
        toast.error("Pin did not persist", { description: errorMessage(err) });
      });
  },

  toggleUnread: (id, value) => {
    const next = value ?? !get().unread[id];
    set((s) => ({ unread: { ...s.unread, [id]: next } }));
    saveBoolMap(UNREAD_SESSIONS_KEY, get().unread);
  },

  setSessionListTab: (tab) => {
    set({ sessionListTab: tab });
    saveListTab(tab);
  },
}));

/* ——— tiny helpers over the state (for non-reactive reads) ——— */

/** the operator's title for a session, or the seed's */
export function sessionListTitle(
  id: string,
  fallback: string,
  renames: Record<string, string>,
): string {
  return renames[id] ?? fallback;
}
