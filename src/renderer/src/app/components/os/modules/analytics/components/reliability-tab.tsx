"use client";

/* ============================================================================
   ANALYTICS — Reliability tab
   ----------------------------------------------------------------------------
   The posture view: how the company's fleet holds up, read only from signals
   the backend actually records. Error rate falls out of the session board's
   terminal sessions, incidents are the audit ledger's own failure events,
   uptime is shown only when a provider reports it. Where a signal has not
   been recorded the card says so and stays empty — nothing is modeled,
   seeded, or filled with a plausible number. The session-duration scatter is
   the live board drawn as bubbles.
   ========================================================================= */

import { useMemo } from "react";
import { ListChecks, Server, Siren, TriangleAlert } from '@/components/ui/icons';
import { ScatterChart } from "@/components/charts";
import type { ScatterPoint } from "@/components/charts";
import { Grid, StatCard, timeAgo } from "@/components/os/primitives";
import { useBootData } from "@/lib/stores/os-boot-store";
import type {
  OsAuditEvent,
  OsProvider,
  OsSessionSummary,
} from "@/lib/types/selfimpulse";
import { EngineReliabilitySection } from "./engine-reliability";
import { ChartCard, DataGate, DAY_MS } from "./shared";

/* ————————————————————————————————————————————————————————
   Failure vocabulary — what the ledger calls an incident
   ———————————————————————————————————————————————————————— */

/** The ledger's four operational failure actions — the incident record. */
const FAILURE_ACTIONS = new Set([
  "connector.error",
  "trigger.error",
  "app.fail",
  "budget.exceeded",
]);

/* ————————————————————————————————————————————————————————
   Signal helpers — only what the data records
   ———————————————————————————————————————————————————————— */

/**
 * Uptime across the providers that actually report one. Providers with no
 * uptime reading are not counted (an unreported provider is not a healthy
 * one); with no readings at all the answer is null, not 100%.
 */
function measuredUptime(providers: OsProvider[]): number | null {
  const measured = providers.filter((p) => p.uptime > 0);
  if (measured.length === 0) return null;
  const weighted = measured.filter((p) => p.spendMonth > 0);
  const pool = weighted.length > 0 ? weighted : measured;
  let weight = 0;
  let acc = 0;
  for (const p of pool) {
    const w = p.spendMonth > 0 ? p.spendMonth : 1;
    acc += w * p.uptime;
    weight += w;
  }
  return weight > 0 ? acc / weight : null;
}

/** Error rate over the board's terminal sessions — done or errored, nothing mid-flight. */
function terminalStats(
  sessions: OsSessionSummary[],
): { failed: number; terminal: number; errorRate: number } {
  const done = sessions.filter((s) => s.status === "done").length;
  const failed = sessions.filter((s) => s.status === "error").length;
  const terminal = done + failed;
  return { failed, terminal, errorRate: terminal > 0 ? (failed / terminal) * 100 : 0 };
}

/** The ledger's failure events, newest first, plus the span of days they cover. */
function incidentStats(events: OsAuditEvent[]): {
  count: number;
  windowDays: number;
  recent: OsAuditEvent[];
} {
  const failures = events
    .filter((e) => FAILURE_ACTIONS.has(e.action))
    .sort((a, b) => b.at.localeCompare(a.at));
  if (failures.length === 0) return { count: 0, windowDays: 0, recent: [] };
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const e of failures) {
    const t = new Date(e.at).getTime();
    if (Number.isNaN(t)) continue;
    min = Math.min(min, t);
    max = Math.max(max, t);
  }
  return {
    count: failures.length,
    windowDays: max > min ? (max - min) / DAY_MS : 0,
    recent: failures.slice(0, 8),
  };
}

/* ————————————————————————————————————————————————————————
   Reliability tab
   ———————————————————————————————————————————————————————— */

export function ReliabilityTab() {
  const { providers, sessions, auditEvents } = useBootData();

  /* One memo computes every signal on the page from the same boot data. */
  const signals = useMemo(() => {
    const uptime = measuredUptime(providers);
    const board = terminalStats(sessions);
    const incidents = incidentStats(auditEvents);
    return { uptime, board, incidents };
  }, [providers, sessions, auditEvents]);

  return (
    <div className="space-y-3 sm:space-y-4">
      <EngineReliabilitySection />
      <DataGate
        ready={sessions.length > 0 || auditEvents.length > 0}
        emptyTitle="No reliability signals yet"
        emptyDescription="The runtime records no sessions or audit events yet. Error rate, incidents, and load appear here as they are recorded."
      >
        <div className="space-y-3 sm:space-y-4">
          <ReliabilityKpiRow signals={signals} sessions={sessions} />

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <DurationScatter sessions={sessions} />
            <RecentIncidents incidents={signals.incidents.recent} />
          </div>
        </div>
      </DataGate>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   KPI row — uptime, error rate, incidents, sessions
   ———————————————————————————————————————————————————————— */

interface ReliabilitySignals {
  uptime: number | null;
  board: { failed: number; terminal: number; errorRate: number };
  incidents: { count: number; windowDays: number; recent: OsAuditEvent[] };
}

function ReliabilityKpiRow({
  signals,
  sessions,
}: {
  signals: ReliabilitySignals;
  sessions: OsSessionSummary[];
}) {
  return (
    <Grid cols={4} className="gap-3">
      <StatCard
        label="Uptime"
        value={signals.uptime == null ? "—" : `${(signals.uptime * 100).toFixed(1)}%`}
        deltaIntent="flat"
        icon={Server}
        footer={
          signals.uptime == null
            ? "no provider reports uptime"
            : "reported by the provider fleet"
        }
      />
      <StatCard
        label="Error rate"
        value={
          signals.board.terminal === 0
            ? "—"
            : `${signals.board.errorRate.toFixed(1)}%`
        }
        deltaIntent="flat"
        icon={TriangleAlert}
        footer={
          signals.board.terminal === 0
            ? "no finished sessions yet"
            : `${signals.board.failed} failed of ${signals.board.terminal} finished sessions`
        }
      />
      <StatCard
        label="Incidents (ledger)"
        value={String(signals.incidents.count)}
        deltaIntent="flat"
        icon={Siren}
        footer={
          signals.incidents.count === 0
            ? "no failure events recorded"
            : `over a ${Math.round(signals.incidents.windowDays)}-day ledger window`
        }
      />
      <StatCard
        label="Sessions"
        value={String(sessions.length)}
        deltaIntent="flat"
        icon={ListChecks}
        footer="read from the task store"
      />
    </Grid>
  );
}

/* ————————————————————————————————————————————————————————
   Session-duration scatter — when sessions start, how long they run
   ———————————————————————————————————————————————————————— */

/** The live board as bubbles: x start hour, y minutes lived, r tokens moved. */
function sessionPoints(sessions: OsSessionSummary[]): ScatterPoint[] {
  return sessions.map((s) => {
    const start = new Date(s.startedAt).getTime();
    const end = new Date(s.updatedAt).getTime();
    const minutes = Math.max(0, (end - start) / 60_000);
    return {
      x: new Date(s.startedAt).getHours(),
      y: Math.round(minutes * 10) / 10,
      r: s.usage.inputTokens + s.usage.outputTokens,
    };
  });
}

function DurationScatter({ sessions }: { sessions: OsSessionSummary[] }) {
  const points = useMemo(() => sessionPoints(sessions), [sessions]);

  if (points.length === 0) {
    return (
      <ChartCard title="Session duration" badge="0 sessions">
        <p className="py-10 text-center text-[length:var(--t-13)] text-muted-foreground">
          No sessions on the board yet.
        </p>
      </ChartCard>
    );
  }

  return (
    <ChartCard
      title="Session duration"
      badge={`${points.length} sessions`}
      footer="Every live session as a bubble — x when it started, y how long it has run, radius the tokens it moved."
    >
      <ScatterChart
        points={points}
        xLabel="hour of day"
        yLabel="minutes"
        width={640}
        height={260}
        ariaLabel="Session duration scatter — start hour of day against minutes run, bubble radius by tokens moved, one point per live session"
      />
    </ChartCard>
  );
}

/* ————————————————————————————————————————————————————————
   Recent incidents — the ledger's failure events, verbatim
   ———————————————————————————————————————————————————————— */

function RecentIncidents({ incidents }: { incidents: OsAuditEvent[] }) {
  return (
    <ChartCard
      title="Recent incidents"
      badge={incidents.length > 0 ? `latest ${incidents.length}` : "none"}
      footer="Failure events from the signed audit ledger, newest first. The ledger records that something failed; repair times are not recorded."
    >
      {incidents.length === 0 ? (
        <p className="py-10 text-center text-[length:var(--t-13)] text-muted-foreground">
          No failure events in the ledger.
        </p>
      ) : (
        <ul className="divide-y divide-border/60">
          {incidents.map((event) => (
            <li key={event.id} className="flex items-baseline gap-3 py-2 first:pt-0 last:pb-0">
              <span className="shrink-0 font-mono text-[length:var(--t-11)] text-destructive/80">
                {event.action}
              </span>
              <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] text-muted-foreground">
                {event.detail || event.target}
              </span>
              <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                {timeAgo(event.at)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </ChartCard>
  );
}
