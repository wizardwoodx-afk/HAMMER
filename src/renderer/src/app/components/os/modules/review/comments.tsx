"use client";

/* ============================================================================
   REVIEW — Comments thread
   ----------------------------------------------------------------------------
   The review notes: one divided panel, one comment per row. Authors render as
   agent avatars for agent ids and initials avatars for member ids. Resolved
   notes wear a success checkmark; notes anchored to code carry a mono file+line
   chip. The composer appends locally only — the note is never sent to the
   backend in this build, and the UI says so.
   ========================================================================= */

import { useState } from "react";
import { Check, MessageSquarePlus, MessagesSquare } from '@/components/ui/icons';
import {
  Kbd,
  SectionHeading,
  timeAgo,
} from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import type {
  OsAgent,
  OsChangeRequest,
  OsMember,
  ReviewComment,
} from "@/lib/types/selfimpulse";
import { personName, useLocalProfile } from "@renderer/lib/localProfile";
import { truncateMiddle } from "./diff-utils";
import { AuthorAvatar, resolveAuthor } from "./author-avatar";

/* ————————————————————————————————————————————————————————
   One comment
   ———————————————————————————————————————————————————————— */

function CommentRow({
  comment,
  agents,
  members,
}: {
  comment: ReviewComment;
  agents: OsAgent[];
  members: OsMember[];
}) {
  const profile = useLocalProfile();
  const author = resolveAuthor(comment.authorId, agents, members, personName(profile) || undefined);

  return (
    <article className="flex gap-3 px-3.5 py-3">
      <AuthorAvatar author={author} size="sm" className="mt-0.5" />

      <div className="min-w-0 flex-1">
        {/* ——— author line ——— */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[length:var(--t-13)] font-medium text-foreground">{author.name}</span>
          <span className="text-[length:var(--t-11)] text-muted-foreground">{timeAgo(comment.at)}</span>

          {comment.resolved && (
            <span className="inline-flex items-center gap-1 rounded-full border border-success/25 bg-success/10 px-1.5 py-0.5 text-[length:var(--t-11)] font-medium text-success">
              <Check className="size-2.5" strokeWidth={2.4} aria-hidden />
              Resolved
            </span>
          )}

          {comment.file && (
            <span
              title={`${comment.file}${comment.line != null ? `:${comment.line}` : ""}`}
              className="inline-flex min-w-0 items-center rounded-[var(--shape-control)] border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground"
            >
              {truncateMiddle(comment.file, 24)}
              {comment.line != null && (
                <span className="text-foreground/70">:{comment.line}</span>
              )}
            </span>
          )}
        </div>

        {/* ——— body ——— */}
        <p className="mt-1 text-[length:var(--t-13)] leading-relaxed whitespace-pre-wrap text-foreground/90">
          {comment.body}
        </p>
      </div>
    </article>
  );
}

/* ————————————————————————————————————————————————————————
   The composer — "Leave a review note", appended optimistically
   ———————————————————————————————————————————————————————— */

function Composer({ onAdd }: { onAdd: (body: string) => void }) {
  const [body, setBody] = useState("");
  const trimmed = body.trim();

  const submit = () => {
    if (!trimmed) return;
    onAdd(trimmed);
    setBody("");
  };

  return (
    <div className="panel-surface rounded-xl p-3">
      <label htmlFor="review-note-composer" className="sr-only">
        Leave a review note
      </label>
      <textarea
        id="review-note-composer"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          /* Enter posts, Shift+Enter breaks a line */
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
        rows={2}
        placeholder="Leave a review note…"
        className="scrollbar-minimal min-h-16 w-full resize-y rounded-xl border border-border bg-background/60 px-3 py-2 text-[length:var(--t-13)] leading-relaxed text-foreground placeholder:text-muted-foreground transition-[border-color,box-shadow] duration-200 focus-visible:border-ring/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <p className="hidden items-center gap-1.5 text-[length:var(--t-11)] text-muted-foreground sm:flex">
          <Kbd>↵</Kbd> post note
          <span aria-hidden className="text-border">·</span>
          <Kbd>⇧↵</Kbd> new line
          <span aria-hidden className="text-border">·</span>
          local note, not sent to the backend
        </p>
        <p className="text-[length:var(--t-11)] text-muted-foreground sm:hidden">
          Local note
        </p>
        <Button
          type="button"
          size="sm"
          onClick={submit}
          disabled={!trimmed}
          className="ml-auto h-7 gap-1.5 px-2.5 text-[length:var(--t-12)] font-medium"
        >
          <MessageSquarePlus className="size-3.5" strokeWidth={1.8} />
          Add note
        </Button>
      </div>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The thread
   ———————————————————————————————————————————————————————— */

export function CommentsSection({
  comments,
  agents,
  members,
  onAdd,
}: {
  /** effective comments — local notes already merged in */
  comments: OsChangeRequest["comments"];
  agents: OsAgent[];
  members: OsMember[];
  onAdd: (body: string) => void;
}) {
  const thread = comments ?? [];
  return (
    <section aria-label="Review notes" className="flex flex-col gap-3">
      <SectionHeading
        label="Review notes"
        count={thread.length > 0 ? `${thread.length}` : undefined}
      />

      {thread.length === 0 ? (
        <div className="panel-surface flex items-center gap-2.5 rounded-xl px-3.5 py-5">
          <MessagesSquare
            className="size-4 shrink-0 text-muted-foreground/80"
            strokeWidth={1.7}
            aria-hidden
          />
          <p className="text-[length:var(--t-13)] text-muted-foreground">
            No notes yet — say what a merge depends on, or ask the branch owner anything.
          </p>
        </div>
      ) : (
        <div className="panel-surface divide-y divide-border/70 overflow-hidden rounded-xl">
          {thread.map((comment) => (
            <CommentRow key={comment.id} comment={comment} agents={agents} members={members} />
          ))}
        </div>
      )}

      <Composer onAdd={onAdd} />
    </section>
  );
}
