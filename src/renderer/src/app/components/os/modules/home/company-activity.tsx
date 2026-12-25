"use client";

/* ============================================================================
   HOME — Company activity
   ----------------------------------------------------------------------------
   The stream, in the same panel language as Today: one card with a quiet
   header (title + count), a footer that says where the whole stream lives,
   and between them the newest fourteen audit events grouped by the day they
   happened — Today, Yesterday, then plain dates. The actor's kind is the
   glyph (agent Bot in ring, person initials, system Cpu), the title and one
   line of detail say what moved, and every row opens the security ledger
   that owns the record. Nothing here writes anything.
   ========================================================================= */

import { useMemo } from "react";
import { Activity, ArrowRight, Bot, Cpu } from '@/components/ui/icons';
import { useBootData } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type { OsAuditEvent } from "@/lib/types/selfimpulse";
import { EmptyState, timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";

/* ——— how many events the panel holds before "See all" ——— */

const EVENT_LIMIT = 14;

/* ——— the row shape this panel renders, derived from the audit ledger ——— */

interface ActivityEvent {
  id: string;
  at: string;
  actorId: string;
  actorKind: "agent" | "person" | "system";
  kind: string;
  title: string;
  detail: string;
}

function toActivityEvent(event: OsAuditEvent): ActivityEvent {
  return {
    id: event.id,
    at: event.at,
    actorId: event.actorId,
    actorKind:
      event.actorKind === "human"
        ? "person"
        : event.actorKind === "agent"
          ? "agent"
          : "system",
    kind: event.action.split(/[.:]/)[0] || "audit",
    title: event.action,
    detail: event.detail || event.target,
  };
}

/* ——— calendar-truth day labels — Today, Yesterday, then plain dates ——— */

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

/** Local calendar day as "2026-12-04" — compared as a string, never parsed. */
function localDay(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${m}-${d}`;
}

/** "2026-12-04" → "Today" / "Yesterday" / "Dec 4" — the group's own header. */
function dayLabelOf(isoDate: string, now: Date): string {
  const today = localDay(now);
  const yesterday = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  if (isoDate === today) return "Today";
  if (isoDate === yesterday) return "Yesterday";
  const [year, month, day] = isoDate.split("-");
  const label = `${MONTHS[Number(month) - 1] ?? "?"} ${Number(day)}`;
  return year === String(now.getFullYear()) ? label : `${label}, ${year}`;
}

/* ——— actor names — the boot data's own directories, ids kept when unknown ——— */

function actorLabel(
  actorId: string,
  actorKind: ActivityEvent["actorKind"],
  members: { id: string; name: string }[],
  agents: { id: string; name: string }[],
): string {
  if (actorKind === "person") {
    const member = members.find((m) => m.id === actorId);
    if (member) return member.name;
  }
  if (actorKind === "agent") {
    const agent = agents.find((a) => a.id === actorId);
    if (agent) return agent.name;
  }
  return actorId.replace(/^(agent|sys|member)-/, "").replace(/^\w/, (c) => c.toUpperCase());
}

/** Two honest letters for a person's glyph — "Nadia Patel" → "NP". */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "··";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/* ——— the actor glyph — one tone circle per kind of mover ——— */

function ActorGlyph({
  event,
  label,
}: {
  event: ActivityEvent;
  label: string;
}) {
  const circle =
    "flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-secondary/60";
  if (event.actorKind === "agent") {
    return (
      <span className={circle} aria-hidden>
        <Bot className="size-3 text-ring" strokeWidth={1.8} />
      </span>
    );
  }
  if (event.actorKind === "person") {
    return (
      <span className={cn(circle, "text-[length:var(--t-11)] font-semibold text-muted-foreground")} aria-hidden>
        {initialsOf(label)}
      </span>
    );
  }
  return (
    <span className={circle} aria-hidden>
      <Cpu className="size-3 text-muted-foreground" strokeWidth={1.8} />
    </span>
  );
}

/* ——— one event, one row — and every row is a real button ——— */

/** The shared row hit-area treatment, borrowed from Today's rows. */
const rowClass = cn(
  "group flex w-full items-center gap-2.5 px-4 py-2.5 text-left",
  "transition-colors duration-150 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30",
);

function ActivityRow({
  event,
  label,
  onOpen,
}: {
  event: ActivityEvent;
  label: string;
  onOpen: () => void;
}) {
  return (
    <li>
      <button type="button" onClick={onOpen} className={rowClass}>
        <ActorGlyph event={event} label={label} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[length:var(--t-13)] font-medium text-foreground">
            {event.title}
          </span>
          <span className="mt-0.5 block truncate text-[length:var(--t-12)] text-muted-foreground">
            {event.detail}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            <time dateTime={event.at}>{timeAgo(event.at)}</time>
          </span>
          <span className="inline-flex items-center rounded-[var(--shape-control)] border border-border bg-secondary/50 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground">
            {event.kind}
          </span>
        </span>
      </button>
    </li>
  );
}

/* ————————————————————————————————————————————————————————
   The section
   ———————————————————————————————————————————————————————— */

export function CompanyActivity() {
  const setModule = useSelfImpulse((s) => s.setModule);
  const setSecurityTab = useSelfImpulse((s) => s.setSecurityTab);
  const { auditEvents, members, agents } = useBootData();

  /* the newest window of the stream, newest first */
  const events = useMemo(
    () =>
      [...auditEvents]
        .map(toActivityEvent)
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, EVENT_LIMIT),
    [auditEvents],
  );

  /* grouped by local calendar day, newest day first (the stream sorts itself) */
  const groups = useMemo(() => {
    const now = new Date();
    const map = new Map<string, ActivityEvent[]>();
    for (const event of events) {
      const at = new Date(event.at);
      const day = Number.isNaN(at.getTime()) ? event.at.slice(0, 10) : localDay(at);
      const bucket = map.get(day);
      if (bucket) bucket.push(event);
      else map.set(day, [event]);
    }
    return [...map.entries()].map(([day, group]) => ({
      label: dayLabelOf(day, now),
      events: group,
    }));
  }, [events]);

  return (
    <section aria-label="Workspace activity" className="mt-8">
      <div className="surface-list flex min-w-0 flex-col overflow-hidden">
        {/* ——— the header — title, count chip, the stream's own words ——— */}
        <div className="flex items-center gap-2 border-b border-border/50 px-4 py-2.5">
          <Activity className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
          <h2 className="truncate text-[length:var(--t-11)] font-semibold text-muted-foreground">
            Workspace activity
          </h2>
          <span className="ml-auto shrink-0 text-[length:var(--t-11)] font-medium tabular-nums text-muted-foreground">
            {events.length} event{events.length === 1 ? "" : "s"}
          </span>
        </div>

        {/* ——— the stream — day by day, row by row ——— */}
        {events.length === 0 ? (
          <EmptyState
            size="compact"
            icon={Activity}
            title="No activity yet"
            description="Audit events appear here as your agents work."
            className="py-8"
          />
        ) : (
          <div className="scrollbar-minimal max-h-[26rem] min-h-0 overflow-y-auto">
            {groups.map((group) => (
              <section key={group.label} aria-label={group.label}>
                <h3 className="sticky top-0 z-10 flex items-baseline gap-2 border-b border-border/45 bg-card px-4 py-1.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
                  {group.label}
                  <span className="tabular-nums text-muted-foreground">
                    {group.events.length}
                  </span>
                </h3>
                <ul className="divide-y divide-border/45">
                  {group.events.map((event) => (
                    <ActivityRow
                      key={event.id}
                      event={event}
                      label={actorLabel(event.actorId, event.actorKind, members, agents)}
                      onOpen={() => {
                        setSecurityTab("audit");
                        setModule("security");
                      }}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}

        {/* ——— the footer — where the whole stream lives ——— */}
        <button
          type="button"
          onClick={() => {
            setSecurityTab("audit");
            setModule("security");
          }}
          className={cn(
            "group flex w-full items-center justify-center gap-1.5 border-t border-border py-2",
            "text-[length:var(--t-12)] text-muted-foreground transition-colors duration-150 hover:bg-accent/60 hover:text-foreground",
            "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30",
          )}
        >
          See all in security
          <ArrowRight
            className="size-3 transition-transform duration-200 ease-out group-hover:translate-x-0.5"
            strokeWidth={1.8}
            aria-hidden
          />
        </button>
      </div>
    </section>
  );
}
