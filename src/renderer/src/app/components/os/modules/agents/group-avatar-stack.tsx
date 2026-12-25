"use client";

/* ============================================================================
   AGENTS module - the group avatar stack
   ----------------------------------------------------------------------------
   A bounded, overlapping row of member avatars with a +N overflow chip - the
   compact way a group shows who is in it. The stack is decorative when the
   group name sits beside it (the default); `label` turns it into one named
   image. Faces come from the same AgentAvatar the rows use, so a member looks
   identical everywhere.
   ========================================================================= */

import { cn } from "@/lib/utils";
import { AgentAvatar } from "./agent-avatar";

/** The smallest identity a stack needs - one resolved agent. */
export interface GroupMemberMark {
  id: string;
  name: string;
  /** One of AVATAR_COLOURS' ids. */
  colour: string;
  /** One of AVATAR_SHAPES' ids. */
  shape: string;
}

export interface GroupAvatarStackProps {
  members: readonly GroupMemberMark[];
  /** Avatar size in px; the overflow chip matches it. */
  size?: number;
  /** How many faces before the +N chip. */
  max?: number;
  label?: string;
  className?: string;
}

export function GroupAvatarStack({
  members,
  size = 24,
  max = 3,
  label,
  className,
}: GroupAvatarStackProps) {
  const shown = members.slice(0, max);
  const extra = Math.max(0, members.length - shown.length);

  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("flex shrink-0 items-center", className)}
    >
      {shown.map((member, index) => (
        <span
          key={member.id}
          className={cn(
            "relative rounded-full ring-2 ring-background",
            index > 0 && "-ml-2",
          )}
          style={{ zIndex: shown.length - index }}
        >
          <AgentAvatar
            size={size}
            colour={member.colour}
            shape={member.shape}
            seed={member.id}
          />
        </span>
      ))}
      {extra > 0 && (
        <span
          aria-hidden
          className="-ml-2 flex items-center justify-center rounded-full bg-secondary text-[length:var(--t-11)] font-medium tabular-nums text-muted-foreground ring-2 ring-background"
          style={{ width: size, height: size }}
        >
          +{extra}
        </span>
      )}
      {members.length === 0 && (
        <span
          aria-hidden
          className="flex items-center justify-center rounded-full border border-dashed border-border text-muted-foreground/60"
          style={{ width: size, height: size }}
        >
          <span className="text-[length:var(--t-11)]">0</span>
        </span>
      )}
    </span>
  );
}
