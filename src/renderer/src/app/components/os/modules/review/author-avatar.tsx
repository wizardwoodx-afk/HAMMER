"use client";

/* ============================================================================
   REVIEW — Author resolution
   ----------------------------------------------------------------------------
   Change-request threads mix two kinds of people: agents (who author the
   changes) and members (who approve them). Comment authors are plain ids that
   could be either. This file resolves an id against the boot roster and renders
   the right avatar — the kit's AgentAvatar shape works for both, since members
   carry the same glyph + accentIndex pair.
   ========================================================================= */

import { AgentAvatar } from "@/components/os/primitives";
import type { OsAgent, OsMember } from "@/lib/types/selfimpulse";

/* ————————————————————————————————————————————————————————
   Resolution
   ———————————————————————————————————————————————————————— */

export interface AuthorRef {
  id: string;
  name: string;
  /** two-letter glyph (agent initial or member initials) */
  glyph: string;
  accentIndex: number;
  kind: "agent" | "member" | "unknown";
  title: string;
}

/** The operator's own id on locally written notes. No member row exists for
    them in the boot roster, so resolution has a named local case instead of
    borrowing a stranger's identity. */
export const LOCAL_AUTHOR_ID = "local-operator";

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "Y";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

/** Resolves a comment/reviewer id to a person, checking agents then members.
    `localName` names the operator for LOCAL_AUTHOR_ID; without it they read
    as "You", never as an invented member. */
export function resolveAuthor(
  authorId: string,
  agents: OsAgent[],
  members: OsMember[],
  localName?: string,
): AuthorRef {
  const agent = agents.find((a) => a.id === authorId);
  if (agent) {
    return {
      id: authorId,
      name: agent.name,
      glyph: agent.glyph,
      accentIndex: agent.accentIndex,
      kind: "agent",
      title: agent.title,
    };
  }

  const member = members.find((m) => m.id === authorId);
  if (member) {
    return {
      id: authorId,
      name: member.name,
      glyph: member.glyph,
      accentIndex: member.accentIndex,
      kind: "member",
      title: member.title,
    };
  }

  /* the operator's own notes: named by the local profile when one exists,
     otherwise plainly "You" */
  if (authorId === LOCAL_AUTHOR_ID) {
    const name = localName?.trim() || "You";
    return {
      id: authorId,
      name,
      glyph: initialsOf(name),
      accentIndex: 0,
      kind: "member",
      title: "this device",
    };
  }

  /* unresolved id — render an honest placeholder instead of a blank */
  if (!authorId) {
    return {
      id: "",
      name: "Unassigned",
      glyph: "–",
      accentIndex: 0,
      kind: "unknown",
      title: "no reviewer assigned",
    };
  }
  return {
    id: authorId,
    name:
      authorId
        .replace(/^(member|agent|user)-/, "")
        .replace(/^\w/, (c) => c.toUpperCase()) || authorId,
    glyph: authorId.slice(0, 2).toUpperCase() || "?",
    accentIndex: 0,
    kind: "unknown",
    title: "unknown author",
  };
}

/* ————————————————————————————————————————————————————————
   Avatar
   ———————————————————————————————————————————————————————— */

/** An avatar for either kind of author, with a tooltip naming them. */
export function AuthorAvatar({
  author,
  size = "sm",
  className,
}: {
  author: AuthorRef;
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
}) {
  return (
    <AgentAvatar
      glyph={author.glyph}
      name={author.name}
      accentIndex={author.accentIndex}
      size={size}
      className={className}
    />
  );
}
