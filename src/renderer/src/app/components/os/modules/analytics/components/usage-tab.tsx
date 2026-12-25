"use client";

/* ============================================================================
   ANALYTICS — Usage tab
   ----------------------------------------------------------------------------
   The token deep-dive: input vs output as a stacked area, the output ratio
   line (how much of the daily stream is generated rather than read), the
   session-source donut computed from the live session list, and sessions
   started per week. Same 60-day series as the overview, sliced differently.
   ========================================================================= */

import { useMemo } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from "recharts";
import type { OsSessionSummary, TokenSeries } from "@/lib/types/selfimpulse";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { formatTokens } from "@/components/os/primitives";
import { useBootData } from "@/lib/stores/os-boot-store";
import {
  AXIS_TICK,
  ChartCard,
  ChartLegendDots,
  DataGate,
  HairGrid,
  chartValueFormatter,
  countByWeek,
  fmtDay,
  tooltipDayLabel,
  weekBuckets,
  weekOpacity,
} from "./shared";

/* ————————————————————————————————————————————————————————
   Daily stream — shared by the stacked area and the ratio line
   ———————————————————————————————————————————————————————— */

interface DailyPoint {
  t: string;
  input: number;
  output: number;
  /** output / (input + output), as a percentage rounded to 0.1 */
  ratio: number;
}

function dailyStream(series: TokenSeries): DailyPoint[] {
  return (series.input ?? []).map((point, i) => {
    const input = point.v;
    const output = series.output?.[i]?.v ?? 0;
    const total = input + output;
    const ratio = total > 0 ? Number(((output / total) * 100).toFixed(1)) : 0;
    return { t: point.t, input, output, ratio };
  });
}

/* ————————————————————————————————————————————————————————
   Usage tab
   ———————————————————————————————————————————————————————— */

export function UsageTab() {
  const { usageSeries, sessions } = useBootData();

  return (
    <DataGate
      ready={usageSeries != null && sessions.length > 0}
      emptyDescription="The backend reports daily token totals only — there is no input/output series to break down yet."
    >
      <div className="space-y-3 sm:space-y-4">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <InputVsOutput series={usageSeries} />
          <OutputRatio series={usageSeries} />
        </div>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <SessionSources sessions={sessions} />
          <SessionsPerWeek sessions={sessions} />
        </div>
      </div>
    </DataGate>
  );
}

/* ————————————————————————————————————————————————————————
   Input vs output — stacked areas, two hues, one stream
   ———————————————————————————————————————————————————————— */

const STREAM_CONFIG = {
  input: { label: "Input", color: "var(--chart-1)" },
  output: { label: "Output", color: "var(--chart-2)" },
} satisfies ChartConfig;

function InputVsOutput({ series }: { series: TokenSeries | null }) {
  const data = useMemo(() => (series ? dailyStream(series) : []), [series]);
  if (!series) return null;
  const inputTotal = data.reduce((acc, d) => acc + d.input, 0);
  const outputTotal = data.reduce((acc, d) => acc + d.output, 0);

  return (
    <ChartCard
      title="Input vs output"
      badge="60 days"
      className="lg:col-span-2"
      legend={
        <ChartLegendDots
          items={[
            { label: "Input", color: "var(--chart-1)" },
            { label: "Output", color: "var(--chart-2)" },
          ]}
        />
      }
      footer={`Stacked: the top edge is the day's total tokens. ${formatTokens(inputTotal)} input and ${formatTokens(outputTotal)} output across the window.`}
    >
      <ChartContainer id="input-vs-output" config={STREAM_CONFIG} className="h-64 aspect-auto">
        <AreaChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
          <HairGrid />
          <XAxis
            dataKey="t"
            tickFormatter={fmtDay}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            minTickGap={40}
          />
          <YAxis
            tickFormatter={formatTokens}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            width={44}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={tooltipDayLabel}
                formatter={chartValueFormatter(formatTokens)}
              />
            }
          />
          <Area
            dataKey="input"
            type="monotone"
            stackId="stream"
            stroke="var(--color-input)"
            strokeWidth={1.4}
            fill="var(--color-input)"
            fillOpacity={0.16}
          />
          <Area
            dataKey="output"
            type="monotone"
            stackId="stream"
            stroke="var(--color-output)"
            strokeWidth={1.4}
            fill="var(--color-output)"
            fillOpacity={0.22}
          />
        </AreaChart>
      </ChartContainer>
    </ChartCard>
  );
}

/* ————————————————————————————————————————————————————————
   Output ratio — how much of the stream is generated, per day
   ———————————————————————————————————————————————————————— */

const RATIO_CONFIG = { ratio: { label: "Output share", color: "var(--chart-4)" } } satisfies ChartConfig;

function OutputRatio({ series }: { series: TokenSeries | null }) {
  const data = useMemo(() => (series ? dailyStream(series) : []), [series]);
  if (!series) return null;

  const avg = data.length > 0 ? data.reduce((acc, d) => acc + d.ratio, 0) / data.length : 0;

  return (
    <ChartCard
      title="Output ratio"
      badge="60 days"
      footer={`Output share of all tokens — ${avg.toFixed(1)}% on average across the window.`}
    >
      <ChartContainer id="output-ratio" config={RATIO_CONFIG} className="h-64 aspect-auto">
        <LineChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
          <HairGrid />
          <XAxis
            dataKey="t"
            tickFormatter={fmtDay}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            minTickGap={48}
          />
          <YAxis
            tickFormatter={(v: number) => `${Math.round(v)}%`}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            width={36}
            domain={["dataMin - 1", "dataMax + 1"]}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={tooltipDayLabel}
                formatter={chartValueFormatter((n) => `${n.toFixed(1)}%`)}
              />
            }
          />
          <Line
            dataKey="ratio"
            type="monotone"
            stroke="var(--color-ratio)"
            strokeWidth={1.7}
            dot={false}
            activeDot={{ r: 2.5, strokeWidth: 0 }}
          />
        </LineChart>
      </ChartContainer>
    </ChartCard>
  );
}

/* ————————————————————————————————————————————————————————
   Session sources — a donut in the chart-1..6 ramp, counts in the legend
   ———————————————————————————————————————————————————————— */

const PIE_CONFIG = {} satisfies ChartConfig;

function SessionSources({ sessions }: { sessions: OsSessionSummary[] }) {
  const data = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of sessions) {
      counts.set(s.source, (counts.get(s.source) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([name, value], i) => ({
        name,
        value,
        color: `var(--chart-${(i % 6) + 1})`,
      }))
      .sort((a, b) => b.value - a.value);
  }, [sessions]);

  const total = data.reduce((acc, d) => acc + d.value, 0);

  return (
    <ChartCard
      title="Session sources"
      badge={`${sessions.length} sessions`}
      footer="Sessions grouped by the source the task store reports for each one."
    >
      <div className="flex flex-col items-center gap-4 sm:flex-row">
        <ChartContainer id="session-sources" config={PIE_CONFIG} className="h-52 w-full max-w-[240px] aspect-auto">
          <PieChart>
            <ChartTooltip
              content={
                <ChartTooltipContent
                  hideLabel
                  formatter={chartValueFormatter((n) => `${n} sessions`)}
                />
              }
            />
            <Pie
              data={data}
              dataKey="value"
              nameKey="name"
              innerRadius="58%"
              outerRadius="88%"
              paddingAngle={2}
              stroke="var(--background)"
              strokeWidth={2}
              minAngle={2}
            >
              {data.map((d) => (
                <Cell key={d.name} fill={d.color} />
              ))}
            </Pie>
          </PieChart>
        </ChartContainer>
        <ul className="grid w-full content-start gap-1 sm:flex-1" aria-label="Sessions by source">
          {data.map((d) => (
            <li key={d.name} className="flex items-center justify-between gap-3 text-[length:var(--t-12)]">
              <span className="flex min-w-0 items-center gap-2 text-foreground">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: d.color }}
                  aria-hidden
                />
                <span className="capitalize">{d.name}</span>
              </span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {d.value}
                <span className="text-muted-foreground"> · </span>
                {total > 0 ? Math.round((d.value / total) * 100) : 0}%
              </span>
            </li>
          ))}
        </ul>
      </div>
    </ChartCard>
  );
}

/* ————————————————————————————————————————————————————————
   Sessions per week — starts bucketed into the last 8 weeks
   ———————————————————————————————————————————————————————— */

const WEEKS_CONFIG = { starts: { label: "Sessions", color: "var(--chart-1)" } } satisfies ChartConfig;

function SessionsPerWeek({ sessions }: { sessions: OsSessionSummary[] }) {
  const data = useMemo(() => {
    const weeks = weekBuckets(8);
    const counts = countByWeek(
      weeks,
      sessions.map((s) => new Date(s.startedAt).getTime()),
    );
    return weeks.map((week, i) => ({ week: week.label, starts: counts[i] }));
  }, [sessions]);

  const total = data.reduce((acc, d) => acc + d.starts, 0);

  return (
    <ChartCard
      title="Sessions per week"
      badge="8 weeks"
      footer={`${total} sessions started in the window — the live week is drawn full-strength.`}
    >
      <ChartContainer id="sessions-per-week" config={WEEKS_CONFIG} className="h-64 aspect-auto">
        <BarChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
          <HairGrid />
          <XAxis
            dataKey="week"
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            interval={0}
            minTickGap={8}
          />
          <YAxis
            allowDecimals={false}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            width={26}
          />
          <ChartTooltip
            content={<ChartTooltipContent formatter={chartValueFormatter((n) => `${n} sessions`)} />}
          />
          <Bar dataKey="starts" fill="var(--color-starts)" radius={[2, 2, 0, 0]}>
            {data.map((d, i) => (
              <Cell key={d.week} fillOpacity={weekOpacity(i, data.length - 1)} />
            ))}
          </Bar>
        </BarChart>
      </ChartContainer>
    </ChartCard>
  );
}
