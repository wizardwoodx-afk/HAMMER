"use client";

/* ============================================================================
   ANALYTICS — Cost tab
   ----------------------------------------------------------------------------
   The money view: the trailing-30-day KPI strip (spend, the prior-window
   comparison, and a linear month-end projection), spend attributed to
   providers through each session's agent model, the model mix as meters, and
   the default route the backend actually stores. The backend exposes no
   per-request routing rules, so none are invented here.
   ========================================================================= */

import { useMemo } from "react";
import { Bar, BarChart, Cell, XAxis, YAxis } from "recharts";
import type { OsAgent, OsModel, OsProvider, OsSessionSummary, TokenSeries } from "@/lib/types/selfimpulse";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Grid, MeterRow, StatCard, formatNumber } from "@/components/os/primitives";
import { useBootData } from "@/lib/stores/os-boot-store";
import {
  AXIS_TICK,
  ChartCard,
  DataGate,
  HairGrid,
  chartValueFormatter,
  fmtUsd,
  rampOpacity,
} from "./shared";

/* ————————————————————————————————————————————————————————
   Cost tab
   ———————————————————————————————————————————————————————— */

export function CostTab() {
  const { usageSeries, sessions, agents, models, providers, defaultModel } = useBootData();

  const ready =
    usageSeries != null &&
    sessions.length > 0 &&
    agents.length > 0 &&
    models.length > 0 &&
    providers.length > 0;

  return (
    <DataGate
      ready={ready}
      emptyDescription="The runtime reports no per-day spend or per-session cost, so the money view has nothing to attribute yet."
    >
      <div className="space-y-3 sm:space-y-4">
        <CostKpis series={usageSeries} />
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <ProviderSpend
            sessions={sessions}
            agents={agents}
            models={models}
            providers={providers}
          />
          <ModelMix sessions={sessions} agents={agents} models={models} />
        </div>
        <DefaultRoute defaultModel={defaultModel} models={models} />
      </div>
    </DataGate>
  );
}

/* ————————————————————————————————————————————————————————
   KPI strip — trailing 30 vs prior 30, projected month-end
   ———————————————————————————————————————————————————————— */

function CostKpis({ series }: { series: TokenSeries | null }) {
  const stats = useMemo(() => {
    if (!series) return null;
    const cost = series.cost ?? [];
    const last30 = cost.slice(-30);
    const prior30 = cost.slice(0, 30);
    const monthSpend = last30.reduce((acc, p) => acc + p.v, 0);
    const priorSpend = prior30.reduce((acc, p) => acc + p.v, 0);
    const momDelta = priorSpend > 0 ? ((monthSpend - priorSpend) / priorSpend) * 100 : 0;

    /* month-end projection: month-to-date plus the trailing pace over the
       days the calendar month has left — a straight-line extrapolation */
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const dayOfMonth = now.getDate();
    const mtd = cost
      .filter((p) => new Date(p.t).getTime() >= monthStart)
      .reduce((acc, p) => acc + p.v, 0);
    const pace = monthSpend / 30;
    const projected = mtd + pace * (daysInMonth - dayOfMonth);

    return { monthSpend, priorSpend, momDelta, projected };
  }, [series]);

  if (!stats) return null;

  return (
    <Grid cols={3} className="gap-3">
      <StatCard
        label="Spend (30d)"
        value={fmtUsd(stats.monthSpend)}
        delta={stats.momDelta}
        deltaIntent={stats.momDelta <= 0 ? "good" : "bad"}
        footer={`vs ${fmtUsd(stats.priorSpend)} prior 30d`}
      />
      <StatCard
        label="Prior 30 days"
        value={fmtUsd(stats.priorSpend)}
        deltaIntent="flat"
        footer="the comparison window"
      />
      <StatCard
        label="Projected month-end"
        value={fmtUsd(stats.projected)}
        deltaIntent="flat"
        footer="month-to-date + trailing pace"
      />
    </Grid>
  );
}

/* ————————————————————————————————————————————————————————
   Spend by provider — each session attributed to its agent
   model's provider, summed, horizontal
   ———————————————————————————————————————————————————————— */

const PROVIDER_CONFIG = { spend: { label: "Spend", color: "var(--chart-1)" } } satisfies ChartConfig;

function ProviderSpend({
  sessions,
  agents,
  models,
  providers,
}: {
  sessions: OsSessionSummary[];
  agents: OsAgent[];
  models: OsModel[];
  providers: OsProvider[];
}) {
  const { rows, total } = useMemo(() => {
    const agentById = new Map(agents.map((a) => [a.id, a]));
    const modelById = new Map(models.map((m) => [m.id, m]));
    const providerById = new Map(providers.map((p) => [p.id, p]));

    const spend = new Map<string, { name: string; spend: number; sessions: number }>();
    for (const session of sessions) {
      const agent = agentById.get(session.agentId);
      const model = agent ? modelById.get(agent.modelId) : undefined;
      const provider = model ? providerById.get(model.providerId) : undefined;
      const key = provider?.id ?? "unattributed";
      const row = spend.get(key) ?? {
        name: provider?.name ?? "Unattributed",
        spend: 0,
        sessions: 0,
      };
      row.spend += session.usage.cost;
      row.sessions += 1;
      spend.set(key, row);
    }
    const sorted = [...spend.values()].sort((a, b) => b.spend - a.spend);
    return {
      rows: sorted.map((r) => ({ name: r.name, spend: Number(r.spend.toFixed(2)) })),
      total: sorted.reduce((acc, r) => acc + r.spend, 0),
    };
  }, [sessions, agents, models, providers]);

  return (
    <ChartCard
      title="Spend by provider"
      badge={`${rows.length} providers`}
      className="lg:col-span-2"
      footer={`Total ${fmtUsd(total)} — each session attributed to its agent's model provider. Sessions without a resolved model are counted as unattributed, never guessed.`}
    >
      <ChartContainer id="provider-spend" config={PROVIDER_CONFIG} className="h-72 aspect-auto">
        <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 12, bottom: 0, left: 0 }}>
          <HairGrid direction="vertical" />
          <XAxis type="number" hide />
          <YAxis
            type="category"
            dataKey="name"
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            width={92}
          />
          <ChartTooltip content={<ChartTooltipContent formatter={chartValueFormatter(fmtUsd)} />} />
          <Bar dataKey="spend" fill="var(--color-spend)" barSize={12} radius={[0, 2, 2, 0]}>
            {rows.map((row, i) => (
              <Cell key={row.name} fillOpacity={rampOpacity(i)} />
            ))}
          </Bar>
        </BarChart>
      </ChartContainer>
    </ChartCard>
  );
}

/* ————————————————————————————————————————————————————————
   Model mix — sessions grouped by the agent's model, meters
   ———————————————————————————————————————————————————————— */

function ModelMix({
  sessions,
  agents,
  models,
}: {
  sessions: OsSessionSummary[];
  agents: OsAgent[];
  models: OsModel[];
}) {
  const rows = useMemo(() => {
    const agentById = new Map(agents.map((a) => [a.id, a]));
    const modelById = new Map(models.map((m) => [m.id, m]));
    const mix = new Map<string, { count: number; cost: number }>();
    for (const session of sessions) {
      const agent = agentById.get(session.agentId);
      const key = agent?.modelId ?? "unattributed";
      const row = mix.get(key) ?? { count: 0, cost: 0 };
      row.count += 1;
      row.cost += session.usage.cost;
      mix.set(key, row);
    }
    return [...mix.entries()]
      .map(([modelId, v]) => ({
        id: modelId,
        name: modelById.get(modelId)?.name ?? modelId,
        count: v.count,
        cost: v.cost,
      }))
      .sort((a, b) => b.count - a.count);
  }, [sessions, agents, models]);

  const maxCount = rows.length > 0 ? rows[0].count : 1;
  const totalSessions = rows.reduce((acc, r) => acc + r.count, 0);

  return (
    <ChartCard
      title="Model mix"
      badge={`${rows.length} models`}
      footer={`${totalSessions} sessions by the model their agent runs.`}
    >
      <div className="scrollbar-minimal max-h-72 space-y-3.5 overflow-y-auto pr-1">
        {rows.map((row) => (
          <MeterRow
            key={row.id}
            label={row.name}
            value={row.count}
            max={maxCount}
            right={
              <>
                {formatNumber(row.count)}
                <span className="text-muted-foreground"> · </span>
                {fmtUsd(row.cost)}
              </>
            }
            colorToken="chart-1"
          />
        ))}
      </div>
    </ChartCard>
  );
}

/* ————————————————————————————————————————————————————————
   Default route — the one routing fact the backend owns
   ———————————————————————————————————————————————————————— */

function DefaultRoute({
  defaultModel,
  models,
}: {
  defaultModel: string | null;
  models: OsModel[];
}) {
  const model = defaultModel ? models.find((m) => m.name === defaultModel) : undefined;

  return (
    <ChartCard
      title="Default route"
      badge={defaultModel ? "configured" : "none"}
      footer="The model every new session starts on, read from Settings. The backend exposes no per-request routing rules, so there is nothing further to list."
    >
      {defaultModel ? (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="font-mono text-[length:var(--t-13)] font-medium text-foreground">{defaultModel}</span>
          {model && (
            <span className="text-[length:var(--t-12)] text-muted-foreground">via {model.providerId}</span>
          )}
        </div>
      ) : (
        <p className="text-[length:var(--t-13)] text-muted-foreground">
          No default model is set. Pick one in Settings → Providers.
        </p>
      )}
    </ChartCard>
  );
}
