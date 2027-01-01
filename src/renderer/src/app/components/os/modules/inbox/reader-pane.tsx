"use client";

/* ============================================================================
   INBOX — Reader pane
   ----------------------------------------------------------------------------
   The right pane: the full message (channel, labels, stamp, from, subject,
   body), the reply thread (agent replies wear a mono "agent" tag), a local
   composer, and the action rail — Reply, Star, Mark unread, and Hand to
   agent / Open session. Replies append locally; nothing persists.
   ========================================================================= */

import { useEffect, useRef, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import {
  ArrowLeft,
  Inbox as InboxIcon,
  MessageSquareReply,
  Send,
  Star,
  Sparkles,
  ArrowRightLeft,
  MailQuestion,
} from '@/components/ui/icons';
import {
  AgentAvatar,
  EmptyState,
  formatDate,
  formatTime,
  TagChip,
  timeAgo,
} from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useBootData } from "@/lib/stores/os-boot-store";
import type { OsMessage } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { channelMeta, ChannelBadge, type ResolvedPerson } from "./people";

/* ——— one reply in the thread ——— */

function ReplyRow({
  authorId,
  body,
  at,
  resolve,
  local,
}: {
  authorId: string;
  body: string;
  at: string;
  resolve: (id: string) => ResolvedPerson;
  local?: boolean;
}) {
  const who = resolve(authorId);
  return (
    <li className="flex gap-3">
      <AgentAvatar
        glyph={who.glyph}
        name={who.name}
        accentIndex={who.accentIndex}
        size="sm"
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-[length:var(--t-13)] font-medium text-foreground">{who.name}</span>
          {who.kind === "agent" && (
            <span className="rounded-full border border-border bg-secondary/60 px-1.5 py-px font-mono text-[length:var(--t-11)] font-medium text-muted-foreground">
              agent
            </span>
          )}
          {local && (
            <span className="rounded-full border border-ring/25 bg-ring/10 px-1.5 py-px font-mono text-[length:var(--t-11)] font-medium text-ring">
              you
            </span>
          )}
          <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {timeAgo(at)}
          </span>
        </div>
        <p className="mt-1 whitespace-pre-wrap text-[length:var(--t-13)] leading-relaxed text-foreground/85">
          {body}
        </p>
      </div>
    </li>
  );
}

/* ——— the reader ——— */

export function ReaderPane({
  message,
  from,
  replies,
  starred,
  isDesktop,
  resolve,
  onBack,
  onToggleStar,
  onMarkUnread,
  onReply,
  sessionExists,
}: {
  message: OsMessage | null;
  from: ResolvedPerson | null;
  replies: OsMessage["replies"];
  starred: boolean;
  isDesktop: boolean;
  resolve: (id: string) => ResolvedPerson;
  onBack: () => void;
  onToggleStar: (id: string) => void;
  onMarkUnread: (id: string) => void;
  onReply: (id: string, body: string) => void;
  sessionExists: (id: string) => boolean;
}) {
  const threadReplies = replies ?? [];
  const scrollRef = useRef<HTMLDivElement>(null);
  /* composer state is scoped to a message id — switching threads folds it
     and drops the draft without an effect, just by identity */
  const [composer, setComposer] = useState<{ messageId: string; draft: string } | null>(null);

  const openSession = useSelfImpulse((s) => s.openSession);
  const setModule = useSelfImpulse((s) => s.setModule);
  const setComposerDraft = useSelfImpulse((s) => s.setComposerDraft);
  const setDraftAgentId = useSelfImpulse((s) => s.setDraftAgentId);
  const bootAgents = useBootData().agents;

  /* new message → the pane returns to the top */
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [message?.id]);

  /* ——— empty state ——— */
  if (!message || !from) {
    return (
      <div className="flex h-full items-center justify-center bg-background px-6">
        <EmptyState
          icon={InboxIcon}
          title="Select a message"
          description="Agents answer the routable ones; you approve what matters."
          className="py-0"
        />
      </div>
    );
  }

  const ch = channelMeta(message.channel);

  /* composer open ⇔ the composer state belongs to the message on screen */
  const composing = composer !== null && composer.messageId === message.id;
  const draft = composing ? composer.draft : "";

  const sendReply = () => {
    const body = draft.trim();
    if (!body) return;
    onReply(message.id, body);
    setComposer(null);
  };

  const handToAgent = () => {
    const target = bootAgents.find((agent) => agent.isPrimary) ?? bootAgents[0];
    const targetName = target?.name ?? "a coworker";
    setComposerDraft(
      `Take over the "${message.subject}" thread from ${from.name} (${ch.label} inbox). Read the thread, draft the reply, and route anything policy-bound to Review.`,
    );
    /* no roster row means no agent to bind the draft to: leave the current
       selection alone rather than pointing it at a hard-coded id */
    if (target) setDraftAgentId(target.id);
    /* the draft is the new session's first message; opening the module
       mounts it with the draft (see the session module's draftSession) */
    setModule("session");
    toast(`Draft prepared for ${targetName}`, {
      description: `“${message.subject}” opens as the new session's first message — review and send it.`,
    });
  };

  const openLinkedSession = () => {
    if (!message.sessionId) return;
    if (sessionExists(message.sessionId)) {
      openSession(message.sessionId);
    } else {
      toast("Session loading…", {
        description: "The session archive is still syncing into the workspace.",
      });
    }
  };

  return (
    <div ref={scrollRef} className="scrollbar-minimal h-full min-h-0 overflow-y-auto overscroll-contain bg-background">
      <div className="flex min-h-full flex-col">
        {/* ——— header ——— */}
        <header className="shrink-0 space-y-3 border-b border-border px-4 pt-4 pb-3 sm:px-5">
          {!isDesktop && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onBack}
              className="h-8 gap-1.5 px-2.5 text-[length:var(--t-12)] text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="size-3.5" strokeWidth={1.7} />
              Inbox
            </Button>
          )}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <ChannelBadge channel={message.channel} />
            <span className="text-[length:var(--t-12)] font-medium text-foreground">{ch.label}</span>
            <span aria-hidden className="text-border">·</span>
            <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {formatDate(message.at)} · {formatTime(message.at)}
            </span>
            {(message.labels ?? []).length > 0 && (
              <span className="flex flex-wrap items-center gap-1.5">
                {(message.labels ?? []).map((label) => (
                  <TagChip key={label}>{label}</TagChip>
                ))}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <AgentAvatar
              glyph={from.glyph}
              name={from.name}
              accentIndex={from.accentIndex}
              size="md"
            />
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-[length:var(--t-13)] font-medium text-foreground">
                <span className="truncate">{from.name}</span>
                {from.kind === "agent" && (
                  <span className="shrink-0 rounded-full border border-border bg-secondary/60 px-1.5 py-px font-mono text-[length:var(--t-11)] font-medium text-muted-foreground">
                    agent
                  </span>
                )}
              </p>
              <p className="truncate text-[length:var(--t-12)] text-muted-foreground">{from.title}</p>
            </div>
          </div>
        </header>

        {/* ——— body + thread ——— */}
        <div className="flex-1 px-4 py-5 sm:px-5">
          <h1 className="text-lg font-semibold leading-snug tracking-tight text-foreground">
            {message.subject}
          </h1>
          <p className="mt-3 whitespace-pre-wrap text-[length:var(--t-14)] leading-relaxed text-foreground/85">
            {message.body}
          </p>

          {/* thread */}
          {threadReplies.length > 0 && (
            <section aria-label="Replies" className="mt-7">
              <div className="flex items-baseline gap-2 border-t border-border pt-5">
                <h2 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
                  Thread
                </h2>
                <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                  {threadReplies.length} {threadReplies.length === 1 ? "reply" : "replies"}
                </span>
              </div>
              <ul className="mt-4 space-y-4">
                {threadReplies.map((r) => (
                  <ReplyRow
                    key={r.id}
                    authorId={r.authorId}
                    body={r.body}
                    at={r.at}
                    resolve={resolve}
                    local={r.authorId === "you"}
                  />
                ))}
              </ul>
            </section>
          )}
        </div>

        {/* ——— composer + actions ——— */}
        <footer className="shrink-0 border-t border-border/60 bg-background px-4 py-3 sm:px-5">
          {composing && (
            <div className="mb-3 space-y-2" aria-label="Reply composer">
              <Textarea
                value={draft}
                onChange={(e) => setComposer({ messageId: message.id, draft: e.target.value })}
                placeholder={`Reply to ${from.name}…`}
                aria-label="Reply body"
                rows={3}
                className="min-h-[76px] rounded-xl border-border bg-card text-[length:var(--t-13)] leading-relaxed placeholder:text-muted-foreground"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    sendReply();
                  }
                }}
              />
              <div className="flex items-center justify-between gap-2">
                <span className="hidden text-[length:var(--t-11)] text-muted-foreground sm:block">
                  Replies append locally — nothing sends for real.
                </span>
                <div className="ml-auto flex items-center gap-1.5">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setComposer(null)}
                    className="h-8 px-3 text-[length:var(--t-12)] text-muted-foreground hover:text-foreground"
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    onClick={sendReply}
                    disabled={draft.trim().length === 0}
                    className="h-8 gap-1.5 text-[length:var(--t-12)]"
                  >
                    <Send className="size-3.5" strokeWidth={1.7} />
                    Send
                  </Button>
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setComposer(composing ? null : { messageId: message.id, draft: "" })}
              aria-expanded={composing}
              className="h-8 gap-1.5 text-[length:var(--t-12)]"
            >
              <MessageSquareReply className="size-3.5" strokeWidth={1.7} />
              Reply
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onToggleStar(message.id)}
              aria-pressed={starred}
              className={cn(
                "h-8 gap-1.5 text-[length:var(--t-12)]",
                starred && "border-ring/25 bg-ring/10 text-ring hover:bg-ring/15 hover:text-ring",
              )}
            >
              <Star className={cn("size-3.5", starred && "fill-ring/40")} strokeWidth={1.7} />
              {starred ? "Starred" : "Star"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onMarkUnread(message.id)}
              className="h-8 gap-1.5 text-[length:var(--t-12)]"
            >
              <MailQuestion className="size-3.5" strokeWidth={1.7} />
              Mark unread
            </Button>
            {message.sessionId ? (
              <Button
                variant="outline"
                size="sm"
                onClick={openLinkedSession}
                className="ml-auto h-8 gap-1.5 text-[length:var(--t-12)]"
              >
                <ArrowRightLeft className="size-3.5" strokeWidth={1.7} />
                Open session
              </Button>
            ) : (
              <Button
                size="sm"
                onClick={handToAgent}
                className="ml-auto h-8 gap-1.5 text-[length:var(--t-12)]"
              >
                <Sparkles className="size-3.5" strokeWidth={1.7} />
                Hand to agent
              </Button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
