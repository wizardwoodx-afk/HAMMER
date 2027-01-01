"use client";

/* ============================================================================
   INBOX — People & channels
   ----------------------------------------------------------------------------
   Message authors and reply authors are agent ids and member ids. Agents
   resolve from boot data; members resolve from boot data or — when a member
   appears in a thread before the roster carries them — fall back to a stable
   identity derived from the id (member-anika → "Anika"). The local "you"
   identity covers replies composed in this workspace.
   Channels get small mono glyph squares — the inbox's only channel chrome.
   ========================================================================= */

import type { InboxChannel, OsAgent, OsMember } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";

/* ——— people ——— */

export interface ResolvedPerson {
  id: string;
  kind: "agent" | "member";
  name: string;
  title: string;
  glyph: string;
  accentIndex: number;
}

/** Stable accent pick for fallback identities — same id, same tone, always. */
function hashAccent(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 6;
}

/** "member-anika" → "Anika" · "agent-k-9" → "K 9" */
function nameFromId(id: string): string {
  const raw = id.replace(/^(agent|member)-/, "");
  const name = raw
    .split(/[-_]/)
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(" ");
  return name.length > 0 ? name : "Unknown";
}

export function resolvePerson(
  id: string,
  agents: OsAgent[],
  members: OsMember[],
): ResolvedPerson {
  if (id === "you") {
    return { id, kind: "member", name: "You", title: "This workspace", glyph: "Y", accentIndex: 0 };
  }
  const agent = agents.find((a) => a.id === id);
  if (agent) {
    return {
      id,
      kind: "agent",
      name: agent.name,
      title: agent.title,
      glyph: agent.glyph,
      accentIndex: agent.accentIndex,
    };
  }
  const member = members.find((m) => m.id === id);
  if (member) {
    return {
      id,
      kind: "member",
      name: member.name,
      title: member.title,
      glyph: member.glyph,
      accentIndex: member.accentIndex,
    };
  }
  const name = nameFromId(id);
  return {
    id,
    kind: "member",
    name,
    title: "Your team",
    glyph: name.slice(0, 2).toUpperCase(),
    accentIndex: hashAccent(id),
  };
}

/* ——— channels ——— */

export const CHANNELS: { value: InboxChannel | "all"; label: string; glyph: string }[] = [
  { value: "all", label: "All", glyph: "•" },
  { value: "slack", label: "Slack", glyph: "#" },
  { value: "email", label: "Email", glyph: "@" },
  { value: "teams", label: "Teams", glyph: "T" },
  { value: "web", label: "Web", glyph: "⌘" },
  { value: "sms", label: "SMS", glyph: "T" },
];

export function channelMeta(channel: InboxChannel | "all") {
  return CHANNELS.find((c) => c.value === channel) ?? CHANNELS[0]!;
}

/** Small mono square — the channel glyph. */
export function ChannelBadge({
  channel,
  className,
}: {
  channel: InboxChannel | "all";
  className?: string;
}) {
  const meta = channelMeta(channel);
  return (
    <span
      title={meta.label}
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-border bg-secondary/60 font-mono text-[length:var(--t-11)] font-semibold leading-none text-muted-foreground",
        className,
      )}
    >
      {meta.glyph}
    </span>
  );
}
