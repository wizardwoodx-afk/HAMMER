"use client";

/* ============================================================================
   INBOX — List pane
   ----------------------------------------------------------------------------
   The left pane: compact header with unread stats, the search field, channel
   chips with live counts, the unread-only toggle and Mark-all-read, then the
   scrolling thread list. Pure view — every bit of state arrives by prop and
   leaves by callback.
   ========================================================================= */

import { CheckCheck, Inbox as InboxIcon, Mail, Search, SearchX, Star } from '@/components/ui/icons';
import { PageHeader, timeAgo } from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Toggle } from "@/components/ui/toggle";
import type { OsMessage } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { CHANNELS, type ResolvedPerson } from "./people";
import { ThreadRow } from "./thread-row";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";

export function InboxListPane({
  messages,
  loaded,
  query,
  onQueryChange,
  channel,
  onChannelChange,
  unreadOnly,
  onUnreadOnlyChange,
  channelCounts,
  unreadCount,
  starredCount,
  totalCount,
  activeMessageId,
  effectiveUnread,
  effectiveStarred,
  replyCountOf,
  resolveFrom,
  onOpen,
  onToggleStar,
  onMarkAllRead,
}: {
  messages: OsMessage[];
  loaded: boolean;
  query: string;
  onQueryChange: (q: string) => void;
  channel: string;
  onChannelChange: (c: string) => void;
  unreadOnly: boolean;
  onUnreadOnlyChange: (v: boolean) => void;
  channelCounts: Record<string, number>;
  unreadCount: number;
  starredCount: number;
  totalCount: number;
  activeMessageId: string | null;
  effectiveUnread: (id: string) => boolean;
  effectiveStarred: (id: string) => boolean;
  replyCountOf: (id: string) => number;
  resolveFrom: (id: string) => ResolvedPerson;
  onOpen: (id: string) => void;
  onToggleStar: (id: string) => void;
  onMarkAllRead: () => void;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* ——— header zone ——— */}
      <div className="shrink-0 space-y-3 border-b border-border px-4 pt-5 pb-3">
        <PageHeader
          title="Inbox"
          subtitle="Messages from every channel. Agents write the reply, you approve it."
          className="sm:flex-col"
          meta={
            <>
              <span className="inline-flex items-center gap-1.5 text-[length:var(--t-11)] font-medium tabular-nums text-muted-foreground">
                <span aria-hidden className="os-status-pulse size-1.5 rounded-full bg-ring" />
                <span className="text-foreground/80">{unreadCount}</span> unread
              </span>
              <span aria-hidden className="text-border">·</span>
              <span className="text-[length:var(--t-11)] font-medium tabular-nums text-muted-foreground">
                <span className="text-foreground/80">{totalCount}</span> threads
              </span>
              <span aria-hidden className="text-border">·</span>
              <span className="inline-flex items-center gap-1.5 text-[length:var(--t-11)] font-medium tabular-nums text-muted-foreground">
                <Star className="size-3 text-muted-foreground/80" strokeWidth={1.7} aria-hidden />
                {starredCount} starred
              </span>
            </>
          }
          actions={
            <Button
              variant="ghost"
              size="sm"
              onClick={onMarkAllRead}
              aria-label="Mark all messages as read"
              className="h-8 gap-1.5 px-2.5 text-[length:var(--t-12)] text-muted-foreground hover:text-foreground"
            >
              <CheckCheck className="size-3.5" strokeWidth={1.7} />
              Mark all read
            </Button>
          }
        />

        {/* search */}
        <div role="search" aria-label="Inbox filters" className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 basis-44">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
              strokeWidth={1.7}
            />
            <Input
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Search subjects, people, labels…"
              aria-label="Search inbox"
              className="h-9 rounded-[var(--shape-control)] border-border bg-card pl-8 pr-4 text-[length:var(--t-13)] placeholder:text-muted-foreground"
            />
          </div>
          <Toggle
            pressed={unreadOnly}
            onPressedChange={onUnreadOnlyChange}
            variant="outline"
            aria-label="Show unread messages only"
            className={cn(
              "h-9 rounded-[var(--shape-control)] px-3 text-[length:var(--t-12)] font-medium transition duration-200 ease-out active:scale-[0.97]",
              unreadOnly && "border-ring/25 bg-ring/10 text-ring hover:bg-ring/15 hover:text-ring",
            )}
          >
            <Mail className="size-3.5" strokeWidth={1.7} />
            Unread
          </Toggle>
        </div>

        {/* channel chips */}
        <div role="group" aria-label="Filter by channel" className="flex flex-wrap items-center gap-1.5">
          {CHANNELS.map((c) => {
            const active = channel === c.value;
            const count = channelCounts[c.value] ?? 0;
            return (
              <button
                key={c.value}
                type="button"
                onClick={() => onChannelChange(c.value)}
                aria-pressed={active}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] border px-3 text-[length:var(--t-12)] font-medium transition duration-200 ease-out active:scale-[0.97]",
                  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                  active
                    ? "border-ring/25 bg-ring/10 text-ring"
                    : "border-border bg-card text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <span aria-hidden className="font-mono text-[length:var(--t-11)] opacity-80">
                  {c.glyph}
                </span>
                {c.label}
                <span className="font-mono text-[length:var(--t-11)] tabular-nums opacity-70">{count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ——— thread list ——— */}
      <div className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {!loaded && messages.length === 0 ? (
          /* a genuine first load: the shape of what is coming. A refresh keeps the thread list on screen. */
          <div className="p-2">
<PageSkeleton kind="list" label="Loading inbox" />
</div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
            <div className="flex size-10 items-center justify-center rounded-xl border bg-card text-muted-foreground">
              {query.trim() !== "" || channel !== "all" || unreadOnly ? (
                <SearchX className="size-4" strokeWidth={1.5} />
              ) : (
                <InboxIcon className="size-4" strokeWidth={1.5} />
              )}
            </div>
            <div className="space-y-1">
              <p className="text-[length:var(--t-13)] font-medium text-foreground">
                {query.trim() !== "" || channel !== "all" || unreadOnly
                  ? "No threads match"
                  : "Inbox zero"}
              </p>
              <p className="mx-auto max-w-[26ch] text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                {query.trim() !== "" || channel !== "all" || unreadOnly
                  ? "Loosen the search, channel, or unread filter to see more threads."
                  : "Every message is handled. Agents answered the routable ones."}
              </p>
            </div>
          </div>
        ) : (
          <ul className="divide-y divide-border/70" aria-label="Message threads">
            {messages.map((m) => (
              <li key={m.id}>
                <ThreadRow
                  message={m}
                  from={resolveFrom(m.fromId)}
                  active={m.id === activeMessageId}
                  unread={effectiveUnread(m.id)}
                  starred={effectiveStarred(m.id)}
                  replyCount={replyCountOf(m.id)}
                  onOpen={onOpen}
                  onToggleStar={onToggleStar}
                />
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* ——— pane footer ——— */}
      {loaded && messages.length > 0 && (
        <footer
          className="shrink-0 border-t border-border/60 bg-background px-4 py-1.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground"
          aria-live="polite"
        >
          {messages.length} of {totalCount} threads
          {messages[0] ? <> · newest {timeAgo(messages[0].at)}</> : null}
        </footer>
      )}
    </div>
  );
}
