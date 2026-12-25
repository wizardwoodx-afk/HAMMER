"use client";

/* ============================================================================
   AGENTS module — detail pane: Stats
   ----------------------------------------------------------------------------
   Four headline numbers, a roster comparison (this agent against the
   busiest agent in the company), and a seven-day activity chart counted
   from the agent's real session timestamps. Pure CSS bars; no chart library.
   ========================================================================= */

import { Activity, Coins, Gauge, MessagesSquare, Wallet } from '@/components/ui/icons';
import type { OsAgent, OsSessionSummary } from "@/lib/types/selfimpulse";
import {
  Grid,
  MeterRow,
  StatCard,
  formatCost,
  formatNumber,
  formatTokens,
} from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import {
  MicroLabel,
  lastSevenDayLabels,
  rosterMaxima,
  weeklyActivity,
} from "./shared";

export function DetailStats({
  agent,
  agents,
  sessions,
}: {
  agent: OsAgent;
  agents: OsAgent[];
  /** the agent's own sessions — the only source of the weekly bars */
  sessions: OsSessionSummary[];
}) {
  const max = rosterMaxima(agents);
  const week = weeklyActivity(sessions);
  const dayLabels = lastSevenDayLabels();
  const weekTotal = week.reduce((a, b) => a + b, 0);
  const weekMax = Math.max(...week, 1);
  const todayIndex = week.length - 1;

  return (
    <div className="space-y-6">
      {/* ——— the four numbers ——— */}
      <Grid cols={4}>
        <StatCard
          label="Sessions completed"
          value={formatNumber(agent.stats.sessionsCompleted)}
          icon={MessagesSquare}
          footer={`${agent.stats.avgTurnsPerSession.toFixed(1)} avg turns`}
        />
        <StatCard
          label="Success rate"
          value={
            <span
              className={cn(
                agent.stats.successRate >= 0.95
                  ? "text-success"
                  : agent.stats.successRate < 0.9
                    ? "text-warning"
                    : "text-foreground",
              )}
            >
              {(agent.stats.successRate * 100).toFixed(1)}%
            </span>
          }
          icon={Gauge}
          footer={`vs ${Math.round(max.success * 100)}% roster best`}
        />
        <StatCard
          label="Total tokens"
          value={formatTokens(agent.stats.totalTokens)}
          icon={Activity}
          footer={`${agent.stats.avgSessionMinutes.toFixed(0)} min avg session`}
        />
        <StatCard
          label="Total cost"
          value={formatCost(agent.stats.totalCost)}
          icon={Wallet}
          footer={`budget ${formatCost(agent.budgetPerSession)}/session`}
        />
      </Grid>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-5">
        {/* ——— weekly activity ——— */}
        <section
          aria-label="Weekly activity"
          className="panel-surface flex flex-col p-4 lg:col-span-3"
        >
          <div className="mb-4 flex items-baseline justify-between gap-2">
            <MicroLabel className="flex items-center gap-1.5">
              <Coins className="size-3" size={12} strokeWidth={1.7} aria-hidden />
              Sessions · last 7 days
            </MicroLabel>
            <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {weekTotal} total · {(weekTotal / 7).toFixed(1)}/day avg
            </span>
          </div>

          {weekTotal === 0 ? (
            <div className="flex h-28 items-center justify-center rounded-lg border border-dashed border-border px-3 text-center text-[length:var(--t-11)] text-muted-foreground">
              No sessions in the last 7 days to chart.
            </div>
          ) : (
            <div
              className="flex h-28 items-end gap-2"
              role="img"
              aria-label={`Sessions per day over the last week, ${dayLabels.join(", ")}: ${week.join(", ")}`}
            >
              {week.map((value, i) => {
              const isToday = i === todayIndex;
              const isMax = value === weekMax && weekMax > 0;
              return (
                <div key={i} className="flex h-full min-w-0 flex-1 flex-col justify-end gap-1.5">
                  <span
                    className={cn(
                      "w-full rounded-full transition-[height] duration-500",
                      isMax || isToday ? "bg-ring/80" : "bg-ring/25",
                      isToday && "ring-1 ring-ring/40",
                    )}
                    style={{ height: `${Math.max(6, (value / weekMax) * 100)}%` }}
                  />
                  <span
                    className={cn(
                      "text-center text-[length:var(--t-11)] tabular-nums",
                      isToday ? "font-semibold text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {value}
                  </span>
                </div>
              );
              })}
            </div>
          )}
          {weekTotal > 0 && (
            <div className="mt-1.5 flex gap-2 border-t border-border pt-2">
              {dayLabels.map((label, i) => (
                <span
                  key={i}
                  className={cn(
                    "min-w-0 flex-1 truncate text-center text-[length:var(--t-11)] ",
                    i === todayIndex ? "font-semibold text-foreground" : "text-muted-foreground",
                  )}
                >
                  {label}
                </span>
              ))}
            </div>
          )}
        </section>

        {/* ——— vs the roster ——— */}
        <section
          aria-label="Against the roster"
          className="panel-surface flex flex-col p-4 lg:col-span-2"
        >
          <div className="mb-4 flex items-baseline justify-between gap-2">
            <MicroLabel>Against the roster</MicroLabel>
            <span className="text-[length:var(--t-11)] text-muted-foreground">share of the leader</span>
          </div>
          <div className="flex flex-1 flex-col justify-center gap-4">
            <MeterRow
              label="Sessions"
              value={agent.stats.sessionsCompleted}
              max={max.sessions}
              right={`${formatNumber(agent.stats.sessionsCompleted)} / ${formatNumber(max.sessions)}`}
            />
            <MeterRow
              label="Tokens"
              value={agent.stats.totalTokens}
              max={max.tokens}
              right={`${formatTokens(agent.stats.totalTokens)} / ${formatTokens(max.tokens)}`}
            />
            <MeterRow
              label="Cost"
              value={agent.stats.totalCost}
              max={max.cost}
              right={`${formatCost(agent.stats.totalCost)} / ${formatCost(max.cost)}`}
            />
            <MeterRow
              label="Success"
              value={agent.stats.successRate}
              max={Math.max(max.success, 0.0001)}
              right={`${(agent.stats.successRate * 100).toFixed(1)}% / ${(max.success * 100).toFixed(1)}%`}
            />
          </div>
        </section>
      </div>

      <p className="text-[length:var(--t-11)] text-muted-foreground">
        Daily bars count this agent&apos;s real sessions by local calendar day. Leader lines compare
        against the top agent in each measure.
      </p>
    </div>
  );
}
