"use client";

/* ============================================================================
   SESSIONS — Grouped list
   ----------------------------------------------------------------------------
   The default view: every session that passes the filter window, grouped by
   the active lens —
     · time   → Live / Today / Yesterday / This week / Earlier
     · space  → one group per space, "No space" always last
     · agent  → agent avatar + name headers, busiest agent first
     · status → the status ramp, live states on top
   Each group renders a hairline panel with divided rows (SessionRow) and an
   aggregate cost in its header. Groups only render when non-empty.
   ========================================================================= */

import { useMemo } from "react";
import {
  formatCost,
  StatusBadge,
} from "@/components/os/primitives";
import { useSelfImpulse, type SessionGroupMode } from "@/lib/stores/os-store";
import type {
  OsAgent,
  OsSessionSummary,
  OsSpace,
  SessionStatus,
} from "@/lib/types/selfimpulse";
import { SessionRow } from "./session-row";
import type { SessionDensity } from "./toolbar";
import { AgentFace } from "@/components/os/modules/session/agent-face";

/* ————————————————————————————————————————————————————————
   Group model
   ———————————————————————————————————————————————————————— */

interface SessionGroup {
  key: string;
  /** uppercase 10.5px label (plain-text groups) */
  label?: string;
  /** status groups render a StatusBadge instead */
  status?: SessionStatus;
  /** space groups carry the space (for its colorToken) */
  space?: OsSpace;
  /** agent groups carry the agent (for its avatar) */
  agent?: OsAgent;
  sessions: OsSessionSummary[];
}

/* ————————————————————————————————————————————————————————
   Time lens — Live (running/waiting) beats every calendar bucket
   ———————————————————————————————————————————————————————— */

type TimeBucket = "live" | "today" | "yesterday" | "week" | "earlier";

const TIME_BUCKETS: { key: TimeBucket; label: string }[] = [
  { key: "live", label: "Live" },
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "This week" },
  { key: "earlier", label: "Earlier" },
];

function timeBucketOf(session: OsSessionSummary): TimeBucket {
  if (session.status === "running" || session.status === "waiting") return "live";
  const updated = new Date(session.updatedAt);
  if (Number.isNaN(updated.getTime())) return "earlier";
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const startOfToday = midnight.getTime();
  const day = 86_400_000;
  const t = updated.getTime();
  if (t >= startOfToday) return "today";
  if (t >= startOfToday - day) return "yesterday";
  if (t >= startOfToday - 6 * day) return "week";
  return "earlier";
}

/* ————————————————————————————————————————————————————————
   Status lens — live ramp first, terminal states last
   ———————————————————————————————————————————————————————— */

const STATUS_ORDER: SessionStatus[] = [
  "running",
  "waiting",
  "sleeping",
  "done",
  "queued",
  "error",
];

/* ————————————————————————————————————————————————————————
   Grouping
   ———————————————————————————————————————————————————————— */

function buildGroups(
  sessions: OsSessionSummary[],
  mode: SessionGroupMode,
  agents: OsAgent[],
  spaces: OsSpace[],
): SessionGroup[] {
  if (sessions.length === 0) return [];

  if (mode === "time") {
    const byBucket = new Map<TimeBucket, OsSessionSummary[]>();
    for (const s of sessions) {
      const bucket = timeBucketOf(s);
      const list = byBucket.get(bucket);
      if (list) list.push(s);
      else byBucket.set(bucket, [s]);
    }
    return TIME_BUCKETS.filter((b) => byBucket.has(b.key)).map((b) => ({
      key: b.key,
      label: b.label,
      sessions: byBucket.get(b.key)!,
    }));
  }

  if (mode === "status") {
    const byStatus = new Map<SessionStatus, OsSessionSummary[]>();
    for (const s of sessions) {
      const list = byStatus.get(s.status);
      if (list) list.push(s);
      else byStatus.set(s.status, [s]);
    }
    const order = [
      ...STATUS_ORDER,
      ...[...byStatus.keys()].filter((st) => !STATUS_ORDER.includes(st)),
    ];
    return order
      .filter((st) => byStatus.has(st))
      .map((st) => ({ key: st, status: st, sessions: byStatus.get(st)! }));
  }

  if (mode === "space") {
    const bySpace = new Map<string, OsSessionSummary[]>();
    for (const s of sessions) {
      const key = s.spaceId ?? "__none__";
      const list = bySpace.get(key);
      if (list) list.push(s);
      else bySpace.set(key, [s]);
    }
    /* roster order for named spaces; unsullied "No space" always last */
    const groups: SessionGroup[] = spaces
      .filter((sp) => bySpace.has(sp.id))
      .map((sp) => ({ key: sp.id, space: sp, sessions: bySpace.get(sp.id)! }));
    const none = bySpace.get("__none__");
    if (none && none.length > 0) {
      groups.push({ key: "__none__", label: "No space", sessions: none });
    }
    return groups;
  }

  /* agent lens — busiest agent first, then by name */
  const byAgent = new Map<string, OsSessionSummary[]>();
  for (const s of sessions) {
    const list = byAgent.get(s.agentId);
    if (list) list.push(s);
    else byAgent.set(s.agentId, [s]);
  }
  const agentGroups: SessionGroup[] = agents
    .filter((a) => byAgent.has(a.id))
    .map((a) => ({ key: a.id, agent: a, sessions: byAgent.get(a.id)! }));
  agentGroups.sort((a, b) => {
    const byCount = b.sessions.length - a.sessions.length;
    if (byCount !== 0) return byCount;
    return (a.agent?.name ?? "").localeCompare(b.agent?.name ?? "");
  });
  return agentGroups;
}

/* ————————————————————————————————————————————————————————
   Group header — uppercase 10.5px tracking-wide label, count
   and aggregate cost on the right; avatar for agent groups
   ———————————————————————————————————————————————————————— */

function GroupHeader({ group }: { group: SessionGroup }) {
  const cost = group.sessions.reduce((sum, s) => sum + s.usage.cost, 0);
  const count = group.sessions.length;

  return (
    <div className="flex items-center gap-2.5">
      {group.agent ? (
        <>
          <AgentFace agent={group.agent} size={18} />
          <h2 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
            {group.agent.name}
          </h2>
          <span className="text-[length:var(--t-11)] text-muted-foreground">
            {group.agent.slug}
          </span>
        </>
      ) : group.status ? (
        /* calm by law: a group badge never pulses — motion lives in the
           open session, not in the ledger's headings */
        <StatusBadge status={group.status} pulse={false} />
      ) : (
        <h2 className="flex items-center gap-2 text-[length:var(--t-11)] font-medium text-muted-foreground">
          {group.space && (
            <span
              aria-hidden
              className="size-2 rounded-full"
              style={{ background: `var(--${group.space.colorToken})` }}
            />
          )}
          {group.label ?? group.space?.name}
        </h2>
      )}

      <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">{count}</span>

      <span className="ml-auto text-[length:var(--t-11)] tabular-nums text-muted-foreground">
        {cost > 0 && formatCost(cost)}
      </span>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The list
   ———————————————————————————————————————————————————————— */

export function SessionsList({
  sessions,
  agents,
  spaces,
  starredIds,
  onToggleStar,
  density,
}: {
  /** pre-filtered, newest-first session window */
  sessions: OsSessionSummary[];
  agents: OsAgent[];
  spaces: OsSpace[];
  starredIds: ReadonlySet<string>;
  onToggleStar: (session: OsSessionSummary) => void;
  density: SessionDensity;
}) {
  const groupMode = useSelfImpulse((s) => s.sessionFilters.groupMode);

  const spaceById = useMemo(() => {
    const map = new Map<string, OsSpace>();
    for (const sp of spaces) map.set(sp.id, sp);
    return map;
  }, [spaces]);

  const groups = useMemo(
    () => buildGroups(sessions, groupMode, agents, spaces),
    [sessions, groupMode, agents, spaces],
  );

  if (groups.length === 0) return null;

  return (
    <div className="flex flex-col gap-5">
      {groups.map((group) => (
        <section key={group.key} aria-label={group.label ?? group.space?.name ?? group.status ?? group.agent?.name ?? "sessions"}>
          <div className="mb-2 px-0.5">
            <GroupHeader group={group} />
          </div>
          <div className="panel-surface si-cascade divide-y divide-border/60 overflow-hidden rounded-xl">
            {group.sessions.map((session) => (
              <SessionRow
                key={session.id}
                session={session}
                space={session.spaceId ? spaceById.get(session.spaceId) : undefined}
                starred={starredIds.has(session.id)}
                onToggleStar={onToggleStar}
                density={density}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
