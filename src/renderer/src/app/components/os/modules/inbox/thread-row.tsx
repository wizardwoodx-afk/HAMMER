"use client";

/* ============================================================================
   INBOX — Thread row
   ----------------------------------------------------------------------------
   One row per thread: unread dot, channel glyph, from, subject, one-line
   preview, time, star, labels, reply count. The row is a real <button>; the
   star is a sibling overlay button (nested interactive elements are illegal
   HTML) positioned inside the row's right rail.
   ========================================================================= */

import { MessageSquareReply, Star } from '@/components/ui/icons';
import { TagChip, timeAgo } from "@/components/os/primitives";
import type { OsMessage } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { ChannelBadge, type ResolvedPerson } from "./people";

/** One-line plain preview of the body — first non-empty line, trimmed hard. */
export function bodyPreview(body: string, max = 96): string {
  const first = body
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0) ?? "";
  return first.length > max ? `${first.slice(0, max).trimEnd()}…` : first;
}

export function ThreadRow({
  message,
  from,
  active,
  unread,
  starred,
  replyCount,
  onOpen,
  onToggleStar,
}: {
  message: OsMessage;
  from: ResolvedPerson;
  active: boolean;
  unread: boolean;
  starred: boolean;
  replyCount: number;
  onOpen: (id: string) => void;
  onToggleStar: (id: string) => void;
}) {
  const labels = message.labels ?? [];
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => onOpen(message.id)}
        aria-label={`Open thread: ${message.subject}`}
        aria-current={active ? "true" : undefined}
        className={cn(
          "flex w-full gap-2.5 rounded-xl py-2.5 pl-3 pr-10 text-left transition-colors duration-150",
          "focus-visible:outline-none",
          active
            ? "border-l-2 border-ring bg-accent/60"
            : "border-l-2 border-transparent hover:bg-accent/40",
        )}
      >
        {/* unread rail */}
        <span className="flex w-1.5 shrink-0 items-start justify-center pt-[7px]">
          {unread ? (
            <span className="size-1.5 rounded-full bg-ring" aria-label="Unread" />
          ) : (
            <span className="size-1.5" aria-hidden />
          )}
        </span>

        {/* body of the row */}
        <span className="min-w-0 flex-1">
          {/* line 1 — channel, from, time */}
          <span className="flex items-center gap-1.5">
            <ChannelBadge channel={message.channel} />
            <span
              className={cn(
                "truncate text-[length:var(--t-12)]",
                unread ? "font-semibold text-foreground" : "font-medium text-foreground/85",
              )}
            >
              {from.name}
              {from.kind === "agent" && (
                <span className="ml-1 font-mono text-[length:var(--t-11)] font-normal text-muted-foreground">
                  agent
                </span>
              )}
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {replyCount > 0 && (
                <span className="inline-flex items-center gap-0.5">
                  <MessageSquareReply className="size-3" strokeWidth={1.7} aria-hidden />
                  {replyCount}
                </span>
              )}
              {timeAgo(message.at)}
            </span>
          </span>

          {/* line 2 — subject */}
          <span
            className={cn(
              "mt-0.5 block truncate text-[length:var(--t-13)]",
              unread ? "font-semibold text-foreground" : "font-medium text-foreground/90",
            )}
          >
            {message.subject}
          </span>

          {/* line 3 — preview */}
          <span className="mt-0.5 block truncate text-[length:var(--t-12)] leading-snug text-muted-foreground">
            {bodyPreview(message.body)}
          </span>

          {/* line 4 — labels */}
          {labels.length > 0 && (
            <span className="mt-1.5 flex flex-wrap items-center gap-1">
              {labels.slice(0, 2).map((label) => (
                <TagChip key={label}>{label}</TagChip>
              ))}
              {labels.length > 2 && (
                <TagChip>
                  <span className="font-mono">+{labels.length - 2}</span>
                </TagChip>
              )}
            </span>
          )}
        </span>
      </button>

      {/* star — sibling overlay, never a nested button */}
      <button
        type="button"
        onClick={() => onToggleStar(message.id)}
        aria-label={starred ? `Unstar: ${message.subject}` : `Star: ${message.subject}`}
        aria-pressed={starred}
        className={cn(
          "absolute right-2 top-2.5 flex size-6 items-center justify-center rounded-[var(--shape-control)] transition duration-200 ease-out active:scale-90",
          "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
          starred && "text-ring hover:text-ring",
        )}
      >
        <Star className={cn("size-3.5", starred && "fill-ring/40")} strokeWidth={1.7} />
      </button>
    </div>
  );
}
