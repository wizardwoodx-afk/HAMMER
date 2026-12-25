"use client";

/* ============================================================================
   AGENTS module — one agent's chats
   ----------------------------------------------------------------------------
   The history, newest first, under the day each chat last moved. A row is its
   title and one quiet line; a mark appears only when a chat is running, waiting
   for an answer, failed or unread. Finding and filtering show up once there is
   enough to find.
   ========================================================================= */

import { useDeferredValue, useMemo, useState } from "react";
import { Pin, Search } from "@/components/ui/icons";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import { timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { chatsByDay, type AgentChat } from "./agent-chats";

const STATE_WORD: Record<string, { word: string; tone: string }> = {
  running: { word: "Working", tone: "text-foreground" },
  waiting: { word: "Waiting for you", tone: "text-warning" },
  error: { word: "Stopped with an error", tone: "text-destructive" },
};

export function DetailSessions({ agent, chats }: { agent: OsAgent; chats: AgentChat[] }) {
  const openSession = useSelfImpulse((s) => s.openSession);
  const unread = useSessionListStore((s) => s.unread);
  const renames = useSessionListStore((s) => s.renames);
  const pinned = useSessionListStore((s) => s.pinned);
  const [query, setQuery] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const needle = useDeferredValue(query).trim().toLowerCase();

  const titled = useMemo(
    () => chats.map((chat) => ({ ...chat, title: renames[chat.id] ?? chat.title })),
    [chats, renames],
  );
  const unreadCount = titled.filter((chat) => unread[chat.id]).length;
  const onlyUnread = unreadOnly && unreadCount > 0;
  const shown = titled.filter(
    (chat) =>
      (!onlyUnread || unread[chat.id]) &&
      (!needle || `${chat.title} ${chat.preview}`.toLowerCase().includes(needle)),
  );

  if (chats.length === 0) {
    return (
      <p className="py-10 text-center text-[length:var(--t-13)] text-muted-foreground">
        No chats with {agent.name} yet. Write above to start the first one.
      </p>
    );
  }

  const open = (id: string) => {
    useSessionListStore.getState().toggleUnread(id, false);
    openSession(id);
  };

  return (
    <div>
      {(chats.length > 6 || unreadCount > 0) && (
        <div className="mb-2 flex h-9 items-center gap-1">
          <label className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              strokeWidth={1.7}
              aria-hidden
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={`Find in ${chats.length} chats`}
              aria-label={`Find a chat with ${agent.name}`}
              className="composer-quiet h-9 w-full bg-transparent pl-8 pr-2 text-[length:var(--t-13)] text-foreground outline-none placeholder:text-muted-foreground"
            />
          </label>
          {unreadCount > 0 && (
            <button
              type="button"
              aria-pressed={onlyUnread}
              onClick={() => setUnreadOnly((only) => !only)}
              className={cn(
                "h-7 shrink-0 rounded-lg px-2.5 text-[length:var(--t-12)] font-medium tabular-nums transition-colors duration-150 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                onlyUnread
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
              )}
            >
              Unread {unreadCount}
            </button>
          )}
        </div>
      )}

      {shown.length === 0 && (
        <p className="py-8 text-center text-[length:var(--t-13)] text-muted-foreground">
          No chat matches that.
        </p>
      )}

      <div className="space-y-5">
        {chatsByDay(shown).map((group) => (
          <section key={group.label} aria-label={group.label}>
            <h2 className="px-3 pb-1 text-[length:var(--t-12)] text-muted-foreground">
              {group.label}
            </h2>
            <ul className="si-chat-list">
              {group.chats.map((chat) => {
                const state = STATE_WORD[chat.status];
                const fresh = Boolean(unread[chat.id]);
                const quiet =
                  chat.preview && chat.preview.trim() !== chat.title.trim()
                    ? chat.preview
                    : chat.turns > 0
                      ? `${chat.turns} ${chat.turns === 1 ? "message" : "messages"}`
                      : "";
                return (
                  <li key={chat.id}>
                    <button
                      type="button"
                      onClick={() => open(chat.id)}
                      className="si-chat-row focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          {fresh && (
                            <span
                              role="img"
                              aria-label="Unread"
                              className="size-1.5 shrink-0 rounded-full bg-foreground"
                            />
                          )}
                          <span
                            className={cn(
                              "min-w-0 truncate text-[length:var(--t-14)] text-foreground",
                              fresh ? "font-semibold" : "font-medium",
                            )}
                          >
                            {chat.title}
                          </span>
                          {(pinned[chat.id] ?? chat.starred) && (
                            <Pin
                              className="size-3 shrink-0 text-muted-foreground"
                              strokeWidth={1.8}
                              aria-label="Pinned"
                            />
                          )}
                        </span>
                        {(state || quiet) && (
                          <span
                            className={cn(
                              "mt-0.5 block truncate text-[length:var(--t-12)]",
                              state ? state.tone : "text-muted-foreground",
                            )}
                          >
                            {state ? state.word : quiet}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-[length:var(--t-12)] tabular-nums text-muted-foreground">
                        {timeAgo(chat.updatedAt)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
