/* ============================================================================
   MEMORY — People resolver
   ----------------------------------------------------------------------------
   Doc authors are agent ids and member ids. Agents resolve from boot data;
   members resolve from boot data or — when a member exists in prose but not
   yet in the roster — fall back to a clean, stable identity derived from the
   id itself (member-anika → "Anika"), so no author ever renders as a raw id.
   ========================================================================= */

import type { OsAgent, OsMember } from "@/lib/types/selfimpulse";

export interface ResolvedAuthor {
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

export function resolveAuthor(
  id: string,
  agents: OsAgent[],
  members: OsMember[],
): ResolvedAuthor {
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
