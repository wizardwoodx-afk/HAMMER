"use client";

/* ============================================================================
   AGENTS module — one agent in the roster
   ----------------------------------------------------------------------------
   Two drawings of the same person. Tiles stand side by side, the face large
   above the name; rows run straight down the page with the last chat beside
   it. Both are one button that opens the agent's page, with "New chat" as a
   sibling that shows on hover or focus.
   ========================================================================= */

import { hasDepartment } from "./teammates";
import { memo, type CSSProperties } from "react";
import { SquarePen } from "@/components/ui/icons";
import { resolveAgentName } from "@shared/identity";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";
import { AgentAvatar } from "./agent-avatar";
import { avatarColour } from "./agent-avatar-data";
import { presenceFromAgentStatus } from "./agent-sidebar-row";
import type { RosterView } from "./agents-view-store";
import { useAgentFaceLook } from "../session/agent-face";

function AgentCardImpl({
  agent,
  view = "tiles",
  unread = 0,
  lastChat,
}: {
  agent: OsAgent;
  view?: RosterView;
  unread?: number;
  lastChat?: { title: string; when: string };
}) {
  const setActiveAgentId = useSelfImpulse((s) => s.setActiveAgentId);
  const setDraftAgentId = useSelfImpulse((s) => s.setDraftAgentId);
  const setComposerDraft = useSelfImpulse((s) => s.setComposerDraft);
  const requestNewSession = useSelfImpulse((s) => s.requestNewSession);
  const look = useAgentFaceLook(agent);
  /* the one naming source: a blank record still reads as the agent */
  const name = resolveAgentName(agent.name);

  const startSession = (e: React.MouseEvent) => {
    e.stopPropagation();
    setDraftAgentId(agent.id);
    setComposerDraft("");
    /* a real blank session (clears the open one), not just a module switch */
    requestNewSession();
  };

  const tiles = view === "tiles";
  const presence = presenceFromAgentStatus(agent.status);
  /* round ten: presence as a word, not colour alone — the dot on the face
     is decoration; working / needs-attention / sleeping / draft are spoken
     on the card. Idle says nothing (quiet is the resting state). */
  const statusWord =
    agent.status === "working"
      ? "Working"
      : agent.status === "error"
        ? "Needs attention"
        : agent.status === "sleeping"
          ? "Sleeping"
          : agent.status === "draft"
            ? "Draft"
            : null;
  const under = [agent.title, hasDepartment(agent) ? agent.department : null].filter(Boolean);

  return (
    <div
      className="group relative w-full min-w-0"
      style={{ "--agent": avatarColour(look.colour).hex } as CSSProperties}
    >
      <button
        type="button"
        onClick={() => setActiveAgentId(agent.id)}
        data-carry-card={agent.id}
        aria-label={`Open ${name}${agent.title ? `, ${agent.title}` : ""}${statusWord ? `, ${statusWord}` : ""}`}
        className={cn(
          tiles ? "si-person-tile" : "si-person-row",
          "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        )}
      >
        <AgentAvatar
          size={tiles ? 104 : 44}
          gaze={tiles ? "aside" : "ahead"}
          colour={look.colour}
          shape={look.shape}
          seed={agent.id}
          status={presence === "idle" ? undefined : presence}
        />
        <span className={cn("min-w-0", tiles ? "w-full text-center" : "flex-1")}>
          <span className={cn("flex items-center gap-1.5", tiles && "justify-center")}>
            <span className="min-w-0 truncate text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
              {name}
            </span>
            {unread > 0 && (
              <span
                aria-label={`${unread} unread`}
                className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-foreground px-1 text-[length:var(--t-11)] font-semibold tabular-nums text-background"
              >
                {unread > 99 ? "99+" : unread}
              </span>
            )}
          </span>
          <span
            className={cn(
              "mt-0.5 flex gap-x-2 text-[length:var(--t-12)] text-muted-foreground",
              tiles && "justify-center",
            )}
          >
            {under.map((part, index) => (
              <span key={`${index}-${part}`} className={index === 0 ? "min-w-0 truncate" : "shrink-0"}>
                {part}
              </span>
            ))}
            {statusWord && (
              <span
                className={cn(
                  "shrink-0 tabular-nums",
                  agent.status === "error" && "font-medium text-warning",
                  agent.status === "working" && "font-medium text-foreground/80",
                )}
              >
                {statusWord}
              </span>
            )}
          </span>
        </span>
        {!tiles && lastChat && (
          <span className="hidden min-w-0 flex-1 items-center gap-3 pr-10 text-[length:var(--t-12)] text-muted-foreground md:flex">
            <span className="min-w-0 flex-1 truncate">{lastChat.title}</span>
            <span className="shrink-0 tabular-nums">{lastChat.when}</span>
          </span>
        )}
      </button>

      {/* quick action — sibling overlay, valid markup, hover + keyboard */}
      <button
        type="button"
        onClick={startSession}
        aria-label={`Start a new session with ${name}`}
        title="New chat"
        className={cn(
          "absolute flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-[opacity,background-color,color,transform] duration-150 hover:bg-foreground/[0.08] hover:text-foreground active:scale-95",
          "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
          "focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
          tiles ? "right-2 top-2" : "right-2 top-1/2 -translate-y-1/2",
        )}
      >
        <SquarePen className="size-4" strokeWidth={1.7} aria-hidden />
      </button>
    </div>
  );
}

export const AgentCard = memo(AgentCardImpl);
