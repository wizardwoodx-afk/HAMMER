"use client";

/* ============================================================================
   NOTICES - the bell, its list, and the card that drops in
   ----------------------------------------------------------------------------
   A notice has a face, because it is someone telling you something. One that
   needs an answer is lit and stays until it is answered; the rest are quiet
   lines you can read or clear.
   ========================================================================= */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "@/lib/orbit-toast";
import { Bell, Check, X } from "@/components/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useNotices, noticeFrom, noticeFromAsk, type Notice } from "@/lib/stores/notice-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { onSettled } from "@/lib/stores/waiting-store";
import { cn } from "@/lib/utils";
import { compactTimeAgo } from "../modules/agents/agent-sidebar-row";
import { Face, useCast } from "../modules/live/cast";
import { openChat } from "../modules/live/open-chat";
import "./notices.css";

/** The chat on screen, if there is one. */
function reading(): string | null {
  return document.hasFocus() ? openTask() : null;
}

/** A chat started just now has no session id yet; its task speaks for it. */
function openTask(): string | null {
  const { activeModule, activeSessionId, activeTask } = useSelfImpulse.getState();
  return activeModule === "session" ? (activeTask?.id ?? activeSessionId) : null;
}

function announce(notice: Notice): void {
  useNotices.getState().add(notice);
  if (notice.read) return;
  toast.custom((id) => <NoticeCard notice={notice} onClose={() => toast.dismiss(id)} />, {
    id: notice.id,
    duration: notice.kind === "needs" ? Infinity : 7000,
    unstyled: true,
    /* one corner, under the window's own keys, away from what you are writing */
    position: "top-right",
    className: "si-notice-slot",
  });
}

/** One subscription, mounted with the shell. */
export function useNoticeFeed(): void {
  useEffect(() => {
    const api = window.selfimpulse;
    const offTask = api?.onTaskEvent?.((event) => {
      const notice = noticeFrom(event, reading());
      if (notice) announce(notice);
    });
    const offAsk = api?.onApprovalRequest?.((request) => {
      const notice = noticeFromAsk(request, reading());
      if (notice) announce(notice);
    });
    /* the store that knows what is still parked decides when a question is over */
    const offWaiting = onSettled((gone) => {
      for (const notice of useNotices.getState().notices) {
        if (notice.kind === "needs" && gone.has(notice.id.slice(4))) {
          toast.dismiss(notice.id);
          useNotices.getState().drop(notice.id);
        }
      }
    });
    /* going to the chat is the answer to its card */
    let last = openTask();
    const offOpen = useSelfImpulse.subscribe(() => {
      const now = openTask();
      if (now === last) return;
      last = now;
      for (const notice of useNotices.getState().notices) {
        if (notice.taskId === now && !notice.read) {
          toast.dismiss(notice.id);
          useNotices.getState().read(notice.id);
        }
      }
    });
    return () => {
      offOpen();
      offTask?.();
      offAsk?.();
      offWaiting();
    };
  }, []);
}

const WORD: Record<Notice["kind"], string> = { done: "finished", problem: "ran into a problem", needs: "needs you" };

function open(notice: Notice): void {
  useNotices.getState().read(notice.id);
  toast.dismiss(notice.id);
  openChat(notice.taskId);
}

export function NoticeCard({ notice, onClose }: { notice: Notice; onClose: () => void }) {
  const person = useCast().who(notice.agentId);
  return (
    <div role="status" data-kind={notice.kind} className="si-notice-card">
      <button type="button" onClick={() => open(notice)} className="si-notice-body">
        <Face person={person} size={44} />
        <span className="min-w-0 flex-1">
          <b>
            {person.name} {WORD[notice.kind]}
          </b>
          <span className="line-clamp-2">{notice.kind === "done" ? notice.title : notice.body}</span>
        </span>
      </button>
      <button type="button" aria-label="Dismiss" onClick={() => { useNotices.getState().read(notice.id); onClose(); }} className="si-notice-close">
        <X className="size-3.5" strokeWidth={2} aria-hidden />
      </button>
      {notice.kind === "needs" && (
        <button type="button" onClick={() => open(notice)} className="si-notice-do">
          Answer
        </button>
      )}
    </div>
  );
}

/** The bell. It sits with the account, and beside a fold when the column is one. */
export function NoticesPopover({ side = "bottom", align = "start" }: { side?: "bottom" | "right"; align?: "start" | "center" | "end" }) {
  const [shown, setShown] = useState(false);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const notices = useNotices((state) => state.notices);
  const unread = notices.filter((notice) => !notice.read).length;
  const needsYou = notices.some((notice) => notice.kind === "needs" && !notice.read);
  const said = unread === 0 ? "Notifications" : `Notifications, ${unread} unread`;

  const groups = useMemo(() => noticeGroups(notices, filter), [notices, filter]);
  const rest = notices.filter((notice) => notice.kind !== "needs");

  return (
    <Popover open={shown} onOpenChange={setShown}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={said}
          title="Notifications"
          className="si-bell focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          <Bell className="size-4" strokeWidth={1.7} aria-hidden />
          {unread > 0 && (
            <span key={unread} aria-hidden data-needs={needsYou || undefined}>
              {unread > 9 ? "9+" : unread}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <span aria-live="polite" className="sr-only">
        {unread > 0 ? said : ""}
      </span>
      <PopoverContent side={side} align={align} sideOffset={8} className="si-notices">
        {/* ——— header: what this is, how much is unread, the two bulk verbs ——— */}
        <div className="si-notices-head">
          <h2 className="si-notices-title">
            Notifications
            {unread > 0 && (
              <span className="si-notices-count" aria-label={`${unread} unread`}>
                {unread > 9 ? "9+" : unread}
              </span>
            )}
          </h2>
          <div className="si-notices-actions">
            {unread > 0 && (
              <button
                type="button"
                onClick={() => useNotices.getState().readAll()}
                className="si-notices-action"
              >
                Mark all read
              </button>
            )}
            {rest.length > 0 && (
              <button
                type="button"
                onClick={() => useNotices.getState().clear()}
                className="si-notices-action"
              >
                Clear finished
              </button>
            )}
          </div>
        </div>

        {/* ——— filter: everything, or only what is still unread ——— */}
        <div className="si-notices-filters" role="group" aria-label="Filter notifications">
          <button
            type="button"
            aria-pressed={filter === "all"}
            onClick={() => setFilter("all")}
            className="si-notices-chip"
          >
            All
          </button>
          <button
            type="button"
            aria-pressed={filter === "unread"}
            onClick={() => setFilter("unread")}
            className="si-notices-chip"
          >
            Unread{unread > 0 ? ` (${unread})` : ""}
          </button>
        </div>

        <div className="si-notices-list scrollbar-minimal">
          {notices.length === 0 ? (
            <div className="si-notices-empty">
              <Bell className="size-5 text-muted-foreground/70" strokeWidth={1.5} aria-hidden />
              <p className="si-notices-empty-title">Nothing here yet</p>
              <p className="si-notices-empty-line">
                You will hear when an agent finishes, gets stuck or needs an answer.
              </p>
            </div>
          ) : groups.length === 0 ? (
            <div className="si-notices-empty">
              <Check className="size-5 text-muted-foreground/70" strokeWidth={1.6} aria-hidden />
              <p className="si-notices-empty-title">You’re all caught up</p>
              <p className="si-notices-empty-line">
                Nothing unread. Finished notices stay here until you clear them.
              </p>
            </div>
          ) : (
            groups.map((group) => (
              <section key={group.id} aria-label={group.label} className="si-notice-group">
                <h3 className="si-notice-group-head">{group.label}</h3>
                {group.notices.map((notice) => (
                  <Line key={notice.id} notice={notice} onOpen={() => setShown(false)}>
                    {notice.kind === "needs" ? (
                      <span className="si-notice-do static!">Answer</span>
                    ) : undefined}
                  </Line>
                ))}
              </section>
            ))
          )}
        </div>

        <p className="si-notices-foot">Opening a notice marks it read and opens its chat.</p>
      </PopoverContent>
    </Popover>
  );
}

type NoticeGroupId = "needs" | "today" | "yesterday" | "earlier";
const GROUP_LABEL: Record<NoticeGroupId, string> = {
  needs: "Needs you",
  today: "Today",
  yesterday: "Yesterday",
  earlier: "Earlier",
};

/** Needs-you first, then the rest by day; the unread filter drops read rows. */
export function noticeGroups(
  notices: readonly Notice[],
  filter: "all" | "unread",
): Array<{ id: NoticeGroupId; label: string; notices: Notice[] }> {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const today = midnight.getTime();
  const yesterday = today - 86_400_000;
  const groups: Record<NoticeGroupId, Notice[]> = { needs: [], today: [], yesterday: [], earlier: [] };
  for (const notice of notices) {
    if (filter === "unread" && notice.read) continue;
    if (notice.kind === "needs") groups.needs.push(notice);
    else if (notice.at >= today) groups.today.push(notice);
    else if (notice.at >= yesterday) groups.yesterday.push(notice);
    else groups.earlier.push(notice);
  }
  return (Object.keys(groups) as NoticeGroupId[])
    .filter((id) => groups[id].length > 0)
    .map((id) => ({ id, label: GROUP_LABEL[id], notices: groups[id] }));
}

function Line({ notice, onOpen, children }: { notice: Notice; onOpen: () => void; children?: ReactNode }) {
  const person = useCast().who(notice.agentId);
  const setRead = useNotices((state) => state.setRead);
  return (
    <div className="group/notice relative">
      <button
        type="button"
        data-kind={notice.kind}
        data-unread={notice.read ? undefined : true}
        onClick={() => {
          onOpen();
          open(notice);
        }}
        className="si-notice-line"
      >
        <Face person={person} size={30} />
        <span className="min-w-0 flex-1">
          <b>
            {person.name} {WORD[notice.kind]}
            {!notice.read && <i role="img" aria-label="Unread" />}
          </b>
          <span className="truncate">{notice.title}</span>
          <span className={cn("line-clamp-2", notice.kind === "problem" && "text-destructive!")}>{notice.body}</span>
        </span>
        <span className="si-notice-side">
          <time>{compactTimeAgo(new Date(notice.at).toISOString())}</time>
          {children}
        </span>
      </button>
      <span className="si-notice-row-actions">
        <button
          type="button"
          aria-label={notice.read ? "Mark as unread" : "Mark as read"}
          title={notice.read ? "Mark as unread" : "Mark as read"}
          onClick={() => setRead(notice.id, !notice.read)}
          className="si-notice-mark"
        >
          <Check className="size-3.5" strokeWidth={2} aria-hidden />
        </button>
        {!children && (
          <button
            type="button"
            aria-label="Remove"
            title="Remove"
            onClick={() => useNotices.getState().drop(notice.id)}
            className="si-notice-mark"
          >
            <X className="size-3.5" strokeWidth={2} aria-hidden />
          </button>
        )}
      </span>
    </div>
  );
}
