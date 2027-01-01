/* ============================================================================
   SHELL · SESSION ROWS — one truthful list of chats
   ----------------------------------------------------------------------------
   The boot snapshot, the saved history and the live task events each know part
   of the story. This is where they become one list, for the sidebar and for
   an agent's own page.
   ========================================================================= */

import type { OsSessionSummary } from "@/lib/types/selfimpulse";

export interface SidebarSessionRow {
  id: string;
  /** the agent that owns the session ("" when the row carries none) */
  agentId: string;
  title: string;
  status: string;
  startedAt: string;
  updatedAt: string;
  starred?: boolean;
  /** basename of the session's workspace folder, when the row carries one */
  workspaceLabel?: string;
}

/** a folder path's display name — trailing separators never win */
function folderBasename(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  return clean.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * The workspace a session row carries, read defensively off whatever fields
 * the row actually has (a task's folders, a workspace path, a cwd). Session
 * summaries today carry none of these, so rows fall back to the picked
 * workspace folder in RecentSessions — never invented per-session data.
 */
function workspaceLabelOf(row: unknown): string | undefined {
  if (!row || typeof row !== "object") return undefined;
  const rec = row as {
    folders?: string[];
    workspacePath?: string;
    workspace?: string;
    cwd?: string;
  };
  const raw = rec.folders?.[0] ?? rec.workspacePath ?? rec.workspace ?? rec.cwd;
  return raw ? folderBasename(raw) : undefined;
}

/**
 * One merged session list for both sidebar sections. Boot summaries carry
 * backend status but are a snapshot; persisted history carries the LIVE
 * streaming flag on its turns, which is the truthful "working right now"
 * signal between boot refreshes. A streaming persisted turn wins.
 */
export function mergeSidebarSessions(
  sessions: OsSessionSummary[],
  persisted: ReadonlyArray<{
    id: string;
    agentId: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    turns: ReadonlyArray<{ streaming?: boolean }>;
  }>,
  live?: ReadonlyMap<string, OsSessionSummary>,
): SidebarSessionRow[] {
  const byId = new Map<string, SidebarSessionRow>();
  for (const s of sessions) {
    byId.set(s.id, {
      id: s.id,
      agentId: s.agentId,
      title: s.title,
      status: s.status,
      startedAt: s.startedAt,
      updatedAt: s.updatedAt,
      starred: s.starred,
      workspaceLabel: workspaceLabelOf(s),
    });
  }
  const normTitle = (t: string) => t.trim().toLowerCase();
  /* Rows indexed by normalized title. The legacy persisted rows below look
     for a twin by title + time window; scanning every row of byId for each
     persisted row was O(persisted × boot) on every streaming write. A title
     bucket keeps the same first-match order (insertion order within the
     bucket) at O(1) per lookup; persisted rows join their bucket as they are
     added, so a later legacy row can still twin with an earlier one. */
  const byTitle = new Map<string, SidebarSessionRow[]>();
  const indexRow = (row: SidebarSessionRow) => {
    const key = normTitle(row.title);
    const bucket = byTitle.get(key);
    if (bucket) bucket.push(row);
    else byTitle.set(key, [row]);
  };
  for (const row of byId.values()) indexRow(row);

  /* Legacy persisted rows keyed by ephemeral sess-live ids duplicate their
   * backend task row (same title, created <1s apart) — fold those back into
   * the boot row instead of listing the conversation twice. */
  const matchedBootIds = new Set<string>();
  for (const p of persisted) {
    const streamingNow = p.turns.some((t) => t.streaming === true);
    const existing = byId.get(p.id);
    if (!existing) {
      const twin = (byTitle.get(normTitle(p.title)) ?? []).find(
        (row) =>
          !matchedBootIds.has(row.id) &&
          Math.abs(Date.parse(row.startedAt) - Date.parse(p.createdAt)) <= 120_000,
      );
      if (twin) {
        matchedBootIds.add(twin.id);
        if (streamingNow && twin.status !== "waiting") twin.status = "running";
        if (p.updatedAt > twin.updatedAt) twin.updatedAt = p.updatedAt;
        continue;
      }
      const row: SidebarSessionRow = {
        id: p.id,
        agentId: p.agentId,
        title: p.title,
        status: streamingNow ? "running" : "idle",
        startedAt: p.createdAt,
        updatedAt: p.updatedAt,
        workspaceLabel: workspaceLabelOf(p),
      };
      byId.set(p.id, row);
      indexRow(row);
    } else if (streamingNow && existing.status !== "waiting") {
      existing.status = "running";
      if (p.updatedAt > existing.updatedAt) existing.updatedAt = p.updatedAt;
    }
  }
  /* Live bridge overrides win last — they are the right-now truth. */
  if (live) {
    for (const summary of live.values()) {
      byId.set(summary.id, {
        id: summary.id,
        agentId: summary.agentId,
        title: summary.title,
        status: summary.status,
        startedAt: summary.startedAt,
        updatedAt: summary.updatedAt,
        starred: summary.starred,
        workspaceLabel: workspaceLabelOf(summary),
      });
    }
  }
  return [...byId.values()];
}
