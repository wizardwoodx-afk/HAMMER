/* ============================================================================
   AGENTS module — every chat one agent has had
   ----------------------------------------------------------------------------
   The same merged list the sidebar reads (boot snapshot, saved history, live
   task events), without what the person deleted or archived, newest first.
   ========================================================================= */

import { useMemo } from "react";
import {
  ARCHIVED_SESSIONS_KEY,
  agentChatRows,
  useLiveTaskOverrides,
} from "@/components/os/shell/app-sidebar";
import { mergeSidebarSessions, type SidebarSessionRow } from "@/components/os/shell/session-rows";
import { useChatHistoryStore } from "@/lib/stores/chat-history-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import type { OsSessionSummary } from "@/lib/types/selfimpulse";

function archivedIds(): ReadonlySet<string> {
  try {
    const raw = localStorage.getItem(ARCHIVED_SESSIONS_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

export interface AgentChat extends SidebarSessionRow {
  /** the last thing said, when the record has it */
  preview: string;
  turns: number;
}

export function useAgentChats(
  agentId: string,
  sessions: readonly OsSessionSummary[],
): AgentChat[] {
  const saved = useChatHistoryStore((s) => s.sessions);
  const deleted = useSessionListStore((s) => s.deleted);
  const live = useLiveTaskOverrides();
  return useMemo(() => {
    const archived = archivedIds();
    const facts = new Map(sessions.map((session) => [session.id, session]));
    const savedTurns = new Map(saved.map((session) => [session.id, session.turns.length]));
    const rows = mergeSidebarSessions([...sessions], saved, live).filter(
      (row) => !deleted[row.id] && !archived.has(row.id),
    );
    return agentChatRows(rows, agentId).map((row) => ({
      ...row,
      preview: facts.get(row.id)?.preview ?? "",
      turns: Math.max(facts.get(row.id)?.turns ?? 0, savedTurns.get(row.id) ?? 0),
    }));
  }, [agentId, sessions, saved, deleted, live]);
}

/** Chats under the day they last moved, in reading order. */
export function chatsByDay<T extends { updatedAt: string }>(
  chats: readonly T[],
  now = new Date(),
): { label: string; chats: T[] }[] {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const DAY = 86_400_000;
  const labelOf = (iso: string) => {
    const at = Date.parse(iso);
    if (at >= midnight) return "Today";
    if (at >= midnight - DAY) return "Yesterday";
    if (at >= midnight - 6 * DAY) return "This week";
    if (at >= midnight - 29 * DAY) return "This month";
    return "Earlier";
  };
  const groups: { label: string; chats: T[] }[] = [];
  for (const chat of chats) {
    const label = labelOf(chat.updatedAt);
    const open = groups.find((group) => group.label === label);
    if (open) open.chats.push(chat);
    else groups.push({ label, chats: [chat] });
  }
  return groups;
}
