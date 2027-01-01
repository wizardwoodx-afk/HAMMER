"use client";

/* What a chat's row can do (pin, rename, archive, delete), and when a chat
   counts as being worked on. One owner for the column and its lists. */

import { useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MoreHorizontal, Trash2 } from '@/components/ui/icons';
import { deleteSessionEverywhere } from "@/components/os/modules/session/session-deletion";
import { useChatHistoryStore } from "@/lib/stores/chat-history-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import type { OsSessionSummary } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";

export const ARCHIVED_SESSIONS_KEY = "selfimpulse:archived-sessions";

/**
 * Shared per-session row actions (pin / rename / archive / delete) for the
 * Recent and Working lists — one state owner in AppSidebar so both lists
 * always agree. Delete is a two-step in-menu confirmation — no bare
 * one-click delete, and no keyboard-glyph chrome on the Delete row.
 */
export function useSessionRowActions() {
  const [archivedIds, setArchivedIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(ARCHIVED_SESSIONS_KEY);
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const renameSession = useSessionListStore((s) => s.renameSession);
  /* The pin lives in the session-list store now — persisted locally and
     synced to the backend task pin there (with rollback on refusal), so the
     header menu, this row menu, and the list ordering all read one owner.
     The boot `starred` flag stays the fallback for sessions the operator
     has never explicitly pinned or unpinned here. */
  const pinned = useSessionListStore((s) => s.pinned);
  const togglePinInStore = useSessionListStore((s) => s.togglePin);

  const isStarred = (id: string, starred?: boolean): boolean => pinned[id] ?? starred ?? false;

  const togglePin = (id: string, currentlyStarred: boolean) => {
    togglePinInStore(id, !currentlyStarred);
  };

  const startRename = (id: string, title: string) => {
    setDraftTitle(title);
    setEditingId(id);
  };

  const commitRename = (id: string, fallbackTitle: string) => {
    const clean = draftTitle.trim();
    if (clean && clean !== fallbackTitle) {
      renameSession(id, clean);
      useChatHistoryStore.getState().renameSession(id, clean);
    }
    setEditingId(null);
  };

  const cancelRename = () => setEditingId(null);

  const archive = (id: string) => {
    setArchivedIds((prev) => {
      const next = prev.includes(id) ? prev : [...prev, id];
      try {
        localStorage.setItem(ARCHIVED_SESSIONS_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
    const api = (
      window as unknown as {
        selfimpulse?: { setTaskArchived?: (id: string, archived: boolean) => Promise<unknown> };
      }
    ).selfimpulse;
    void api?.setTaskArchived?.(id, true);
  };

  const removeSession = (id: string) => {
    /* One path shared with the session header: stop the run, delete through
       the session-list store, drop the saved history, close it when open.
       The old code deleted twice (the store and here) and left the second
       rejection unhandled - the row survived when the store's call lost. */
    void deleteSessionEverywhere({ id });
  };

  return {
    isStarred,
    archivedIds,
    editingId,
    draftTitle,
    setDraftTitle,
    togglePin,
    startRename,
    commitRename,
    cancelRename,
    archive,
    removeSession,
  };
}

export type SessionRowActionsState = ReturnType<typeof useSessionRowActions>;

export function SessionRowActions({
  sessionId,
  title,
  starred,
  actions,
  onDelete,
  alwaysVisible = false,
}: {
  sessionId: string;
  title: string;
  starred: boolean;
  actions: SessionRowActionsState;
  onDelete: () => void;
  /** Working rows keep the trigger on screen at all times — a hover-only
   *  affordance is why working chats read as undeletable. */
  alwaysVisible?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setConfirming(false);
      }}
    >
      <DropdownMenuTrigger asChild>
        {/* Always laid out (opacity-revealed): a display:none trigger
            measures at 0,0 when Radix opens, which flung this menu to
            the sidebar top (live bug). */}
        <button
          type="button"
          aria-label={`Actions for ${title}`}
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "absolute right-1 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-[opacity,background-color,color] duration-150 ease-out hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            alwaysVisible ? "opacity-100" : "opacity-0 group-hover/row:opacity-100",
          )}
        >
          <MoreHorizontal className="size-3.5" strokeWidth={2} aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52 p-1.5">
        {confirming ? (
          <>
            <div className="px-2 py-1.5">
              <p className="text-[length:var(--t-13)] font-medium text-foreground">Delete this chat?</p>
              <p className="mt-0.5 text-[length:var(--t-12)] text-destructive">Permanent &mdash; can&rsquo;t be undone.</p>
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => {
                setOpen(false);
                onDelete();
              }}
              className="gap-2 text-[length:var(--t-13)] font-medium text-destructive focus:text-destructive"
            >
              <Trash2 className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
              <span className="flex-1">Delete chat</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={(e) => {
                e.preventDefault();
                setConfirming(false);
              }}
              className="text-[length:var(--t-13)]"
            >
              <span className="flex-1">Cancel</span>
            </DropdownMenuItem>
          </>
        ) : (
          <>
            <DropdownMenuItem
              onSelect={() => actions.togglePin(sessionId, starred)}
              className="text-[length:var(--t-13)]"
            >
              <span className="flex-1">{starred ? "Unpin" : "Pin"}</span>
              <span className="os-kbd ml-6 shrink-0">P</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => actions.startRename(sessionId, title)}
              className="text-[length:var(--t-13)]"
            >
              <span className="flex-1">Rename</span>
              <span className="os-kbd ml-6 shrink-0">R</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => actions.archive(sessionId)} className="text-[length:var(--t-13)]">
              <span className="flex-1">Archive</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={(e) => {
                e.preventDefault();
                setConfirming(true);
              }}
              className="gap-2 text-[length:var(--t-13)] font-medium text-destructive focus:text-destructive"
            >
              <Trash2 className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
              <span className="flex-1">Delete</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const WORKING_STALE_MS = 5 * 60 * 1000;

export function isLiveWorking(
  s: { id: string; status: string; updatedAt: string },
  live: ReadonlyMap<string, OsSessionSummary> | undefined,
  nowMs: number,
): boolean {
  if (s.status !== "running" && s.status !== "waiting") return false;
  if (live?.has(s.id)) return true;
  const updated = Date.parse(s.updatedAt);
  return Number.isFinite(updated) && nowMs - updated < WORKING_STALE_MS;
}
/** Live elapsed label for a working session: 5s, 2m, 1h05m. */
export function elapsedLabel(iso: string, nowMs: number): string {
  const start = Date.parse(iso);
  if (!Number.isFinite(start)) return "";
  const secs = Math.max(0, Math.floor((nowMs - start) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  return `${hours}h${String(mins % 60).padStart(2, "0")}m`;
}

