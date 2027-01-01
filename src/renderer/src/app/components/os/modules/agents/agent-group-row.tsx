"use client";

/* ============================================================================
   AGENTS module - one group in the rail
   ----------------------------------------------------------------------------
   The chat-list row a group gets: an overlapping member stack, the name, the
   member count (with a quiet "team" word at three or more), and the last
   activity time. One button, selected like an agent row.
   ========================================================================= */

import { cn } from "@/lib/utils";
import { avatarColour } from "./agent-avatar-data";
import type { AgentGroup } from "./agents-view-store";
import { compactTimeAgo } from "./agent-sidebar-row";
import { GroupAvatarStack, type GroupMemberMark } from "./group-avatar-stack";

export interface AgentGroupRowProps {
  group: AgentGroup;
  /** Resolved members (unknown saved ids are not shown). */
  members: readonly GroupMemberMark[];
  active?: boolean;
  onOpen: () => void;
}

/** The team word starts at three members: that is when a group can work as one. */
export const GROUP_TEAM_SIZE = 3;

export function AgentGroupRow({ group, members, active = false, onOpen }: AgentGroupRowProps) {
  const count = members.length;
  const team = count >= GROUP_TEAM_SIZE;
  const time = compactTimeAgo(group.updatedAt);

  return (
    <button
      type="button"
      data-group-row={group.id}
      aria-current={active ? "true" : undefined}
      title={`${group.name} - ${count} member${count === 1 ? "" : "s"}`}
      onClick={onOpen}
      className={cn(
        "group/group-row flex w-full items-center gap-2.5 rounded-[var(--shape-control)] px-2 py-1.5 text-left",
        "transition-[background-color,box-shadow,color] duration-150 ease-out motion-reduce:transition-none",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        active
          ? "bg-[image:var(--gradient-active-neutral)] text-foreground ring-1 ring-ring/35"
          : "text-foreground hover:bg-accent/60",
      )}
    >
      <GroupAvatarStack members={members} size={24} max={3} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate text-[length:var(--t-13)] font-medium leading-tight">
            {group.name}
          </span>
          {time && (
            <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {time}
            </span>
          )}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 truncate text-[length:var(--t-11)] leading-snug text-muted-foreground">
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: avatarColour(group.colour).hex }}
          />
          <span className="truncate">
            {count === 0 ? "No members yet" : `${count} member${count === 1 ? "" : "s"}`}
          </span>
          {team && (
            <span className="shrink-0 rounded-full border border-ring/25 bg-ring/10 px-1.5 text-[length:var(--t-11)] font-medium text-ring">
              team
            </span>
          )}
        </span>
      </span>
    </button>
  );
}
