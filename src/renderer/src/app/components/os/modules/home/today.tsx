"use client";

import { PageSkeleton } from "@/components/skeletons/PageSkeleton";
import {
  ArrowRight,
  Globe,
  Hash,
  Inbox as InboxIcon,
  Mail,
  MessageSquare,
  MessagesSquare,
  ShieldCheck,
  Users,
  type LucideIcon,
} from '@/components/ui/icons';
import { useBootData, useOsBoot } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { STATUS_LABELS } from "@/lib/nav";
import { EmptyState, SectionHeading, timeAgo } from "@/components/os/primitives";
import type {
  InboxChannel,
  OsAgent,
  OsChangeRequest,
  OsMember,
  OsMessage,
  OsSessionSummary,
} from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";

/* ============================================================================
   HOME — Today
   Three panels of what the company needs a human for right now: what's
   running, what's waiting on review, and what's unread. Every row is a door
   into the module that owns it; an empty panel says so in one quiet sentence.
   ========================================================================= */

const MAX_ROWS = 4;

/* ——— channel glyphs ——— */

const CHANNEL_ICONS: Record<InboxChannel, LucideIcon> = {
  slack: Hash,
  email: Mail,
  teams: Users,
  web: Globe,
  sms: MessageSquare,
};

/* ——— from-lookup: a message can come from a member or an agent ——— */

function fromLabel(
  fromId: string,
  members: OsMember[],
  agents: OsAgent[],
): string {
  const member = members.find((m) => m.id === fromId);
  if (member) return member.name;
  const agent = agents.find((a) => a.id === fromId);
  if (agent) return agent.name;
  // unknown author — prettify the id ("member-anika" → "Anika")
  return fromLabelFallback(fromId);
}

function fromLabelFallback(fromId: string): string {
  return fromId
    .replace(/^(member|agent)-/, "")
    .replace(/^\w/, (c) => c.toUpperCase());
}

/* ————————————————————————————————————————————————————————
   Panel chrome
   ———————————————————————————————————————————————————————— */

function TodayPanel({
  label,
  icon: Icon,
  count,
  footerLabel,
  onFooter,
  hydrated,
  hasContent = false,
  children,
}: {
  label: string;
  icon: LucideIcon;
  count?: number;
  footerLabel: string;
  onFooter: () => void;
  hydrated: boolean;
  /** rows already exist (possibly stale): keep them on screen while the
      domain refreshes instead of painting a loader over real content */
  hasContent?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border/45 px-4 py-2.5">
        <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
        <h3 className="truncate text-[length:var(--t-11)] font-semibold text-muted-foreground">
          {label}
        </h3>
        {count != null && (
          <span className="ml-auto shrink-0 text-[length:var(--t-11)] font-medium tabular-nums text-muted-foreground">
            {count}
          </span>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {hydrated || hasContent ? (
          children
        ) : (
          <div className="min-h-16 flex-1 p-3">
            <PageSkeleton kind="lines" label={`Loading ${label.toLowerCase()}`} />
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={onFooter}
        className={cn(
          "group flex w-full items-center justify-center gap-1.5 border-t border-border/45 py-2",
          "text-[length:var(--t-12)] text-muted-foreground transition-colors duration-150 hover:bg-accent/40 hover:text-foreground",
          "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30",
        )}
      >
        {footerLabel}
        <ArrowRight
          className="size-3 transition-transform duration-200 ease-out group-hover:translate-x-0.5"
          strokeWidth={1.8}
          aria-hidden
        />
      </button>
    </div>
  );
}

/** the shared row hit-area treatment — every row is a real button */
const rowClass = cn(
  "group flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left",
  "transition-colors duration-150 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30",
);

/** the shared empty grammar fills whatever room the panel has left */
const emptyClass = "h-full flex-1";

/* ————————————————————————————————————————————————————————
   Live sessions — click opens the session module
   ———————————————————————————————————————————————————————— */

function SessionsPanelBody({ sessions, agents }: { sessions: OsSessionSummary[]; agents: OsAgent[] }) {
  const openSession = useSelfImpulse((s) => s.openSession);

  if (sessions.length === 0) {
    return (
      <EmptyState
        size="compact"
        icon={MessagesSquare}
        title="No live sessions"
        description="Running and waiting sessions appear here."
        className={emptyClass}
      />
    );
  }

  return (
    <ul className="divide-y divide-border">
      {sessions.map((s) => {
        const agent = agents.find((a) => a.id === s.agentId);
        return (
          <li key={s.id}>
            <button type="button" onClick={() => openSession(s.id)} className={rowClass}>
              <span
                aria-hidden
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  s.status === "running" ? "bg-ring os-status-pulse" : "bg-warning",
                )}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[length:var(--t-13)] font-medium text-foreground">
                  {s.title}
                </span>
                <span className="mt-0.5 block truncate text-[length:var(--t-11)] text-muted-foreground">
                  {agent?.name ?? "Unassigned"}
                </span>
              </span>
              <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                <time dateTime={s.updatedAt}>{timeAgo(s.updatedAt)}</time>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/* ————————————————————————————————————————————————————————
   Review queue — click opens the review module
   ———————————————————————————————————————————————————————— */

function ReviewPanelBody({ requests, agents }: { requests: OsChangeRequest[]; agents: OsAgent[] }) {
  const setModule = useSelfImpulse((s) => s.setModule);
  const setActiveChangeRequestId = useSelfImpulse((s) => s.setActiveChangeRequestId);

  if (requests.length === 0) {
    return (
      <EmptyState
        size="compact"
        icon={ShieldCheck}
        title="Nothing to review"
        description="Change requests that need a human decision appear here."
        className={emptyClass}
      />
    );
  }

  return (
    <ul className="divide-y divide-border">
      {requests.map((cr) => {
        const agent = agents.find((a) => a.id === cr.agentId);
        return (
          <li key={cr.id}>
            <button
              type="button"
              onClick={() => {
                setActiveChangeRequestId(cr.id);
                setModule("review");
              }}
              className={rowClass}
            >
              <span
                aria-hidden
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  cr.status === "changes_requested" ? "bg-warning" : "bg-ring",
                )}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[length:var(--t-13)] font-medium text-foreground">
                  <span className="mr-1.5 font-mono text-[length:var(--t-11)] font-normal text-muted-foreground">
                    #{cr.number}
                  </span>
                  {cr.title}
                </span>
                <span className="mt-0.5 block truncate text-[length:var(--t-11)] text-muted-foreground">
                  {agent?.name ?? "Unknown"} · {STATUS_LABELS[cr.status] ?? cr.status}
                </span>
              </span>
              <span className="shrink-0 whitespace-nowrap font-mono text-[length:var(--t-11)] tabular-nums">
                <span className="text-success">+{cr.additions}</span>{" "}
                <span className="text-destructive">−{cr.deletions}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/* ————————————————————————————————————————————————————————
   Unread inbox — click opens the inbox module
   ———————————————————————————————————————————————————————— */

function InboxPanelBody({
  messages,
  members,
  agents,
}: {
  messages: OsMessage[];
  members: OsMember[];
  agents: OsAgent[];
}) {
  const setModule = useSelfImpulse((s) => s.setModule);

  if (messages.length === 0) {
    return (
      <EmptyState
        size="compact"
        icon={InboxIcon}
        title="Inbox zero"
        description="Unread messages from every channel appear here."
        className={emptyClass}
      />
    );
  }

  return (
    <ul className="divide-y divide-border">
      {messages.map((m) => {
        const ChannelIcon = CHANNEL_ICONS[m.channel] ?? MessageSquare;
        return (
          <li key={m.id}>
            <button type="button" onClick={() => setModule("inbox")} className={rowClass}>
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border bg-secondary/60 text-muted-foreground">
                <ChannelIcon className="size-3" strokeWidth={1.7} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[length:var(--t-13)] font-medium text-foreground">
                  {m.subject}
                </span>
                <span className="mt-0.5 block truncate text-[length:var(--t-11)] text-muted-foreground">
                  {fromLabel(m.fromId, members, agents)} · {m.channel}
                </span>
              </span>
              <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                <time dateTime={m.at}>{timeAgo(m.at)}</time>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/* ————————————————————————————————————————————————————————
   The section
   ———————————————————————————————————————————————————————— */

export function TodaySection() {
  const data = useBootData();
  const loaded = useOsBoot((s) => s.loaded);
  const setModule = useSelfImpulse((s) => s.setModule);

  const liveAll = data.sessions
    .filter((s) => s.status === "running" || s.status === "waiting")
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const live = liveAll.slice(0, MAX_ROWS);

  const queueAll = data.changeRequests
    .filter((cr) => cr.status === "open" || cr.status === "changes_requested")
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const queue = queueAll.slice(0, MAX_ROWS);

  const unreadAll = data.messages
    .filter((m) => m.unread)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const unread = unreadAll.slice(0, MAX_ROWS);

  return (
    <section aria-label="Today" className="mt-8">
      <SectionHeading
        label="Today"
        actions={
          <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
            {liveAll.length} live · {queueAll.length} to review · {unreadAll.length} unread
          </span>
        }
      />
      <div className="surface-strip mt-3 grid grid-cols-1 divide-y divide-border/45 overflow-hidden lg:grid-cols-3 lg:divide-x lg:divide-y-0">
        <TodayPanel
          label="Live sessions"
          icon={MessagesSquare}
          count={liveAll.length}
          footerLabel="All sessions"
          onFooter={() => setModule("sessions")}
          hydrated={loaded.sessions}
          hasContent={live.length > 0}
        >
          <SessionsPanelBody sessions={live} agents={data.agents} />
        </TodayPanel>

        <TodayPanel
          label="Review queue"
          icon={ShieldCheck}
          count={queueAll.length}
          footerLabel="All reviews"
          onFooter={() => setModule("review")}
          hydrated={loaded.review}
          hasContent={queue.length > 0}
        >
          <ReviewPanelBody requests={queue} agents={data.agents} />
        </TodayPanel>

        <TodayPanel
          label="Unread inbox"
          icon={InboxIcon}
          count={unreadAll.length}
          footerLabel="All messages"
          onFooter={() => setModule("inbox")}
          hydrated={loaded.inbox}
          hasContent={unread.length > 0}
        >
          <InboxPanelBody messages={unread} members={data.members} agents={data.agents} />
        </TodayPanel>
      </div>
    </section>
  );
}

