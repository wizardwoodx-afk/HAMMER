"use client";

/* ============================================================================
   KIT · CHARTS — the full visualization module (round 28).
   Standard charts ride recharts (the app's chart engine, already themed
   through ui/chart tokens); the exotic families — violin/box/raincloud,
   streamgraph/horizon, chord/alluvial/wheel, sunburst/icicle/flame,
   candlestick/OHLC/volume-profile, gantt/x-range/control — are compact
   hand-rolled SVG over your data. Every value your mouse can read is
   titled; every chart is labelled for assistive tech.
   ============================================================================ */

import * as React from "react";
import {
  Area as RArea,
  AreaChart as RAreaChart,
  Bar as RBar,
  BarChart as RBarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line as RLine,
  LineChart as RLineChart,
  Pie as RPie,
  PieChart as RPieChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  RadialBar,
  RadialBarChart as RRadialBarChart,
  Radar as RRadar,
  RadarChart as RRadarChart,
  ResponsiveContainer,
  Sankey as RSankey,
  Scatter as RScatter,
  ScatterChart as RScatterChart,
  Tooltip,
  Treemap as RTreemap,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";

import { cn } from "@/lib/utils";

export type ChartDatum = Record<string, string | number>;
export type SeriesDef = { key: string; label?: string; color?: string };

const PALETTE = ["var(--chart-1, #8a6d3b)", "var(--chart-2, #5b8def)", "var(--chart-3, #48a26a)", "var(--chart-4, #d0604e)", "var(--chart-5, #8b6fd6)"];
const colorOf = (s: SeriesDef, i: number) => s.color ?? PALETTE[i % PALETTE.length];

const AXIS_TICK = { fill: "var(--muted-foreground)", fontSize: 11 } as const;

function Frame({
  title,
  height = 260,
  className,
  describe,
  children,
}: {
  title: string;
  height?: number;
  className?: string;
  describe?: string;
  children: React.ReactNode;
}) {
  return (
    <figure className={cn("w-full", className)} role="img" aria-label={describe ?? title}>
      <figcaption className="text-muted-foreground pb-2 text-[length:var(--t-12)] font-medium">{title}</figcaption>
      <div style={{ height }}>{children}</div>
    </figure>
  );
}

interface SeriesChartProps {
  data: ChartDatum[];
  series: SeriesDef[];
  xKey?: string;
  height?: number;
  title?: string;
  className?: string;
  stacked?: boolean;
  smooth?: boolean;
}

function Axes({ xKey }: { xKey: string }) {
  return (
    <>
      <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
      <XAxis dataKey={xKey} tick={AXIS_TICK} axisLine={{ stroke: "var(--border)" }} tickLine={false} />
      <YAxis tick={AXIS_TICK} axisLine={false} tickLine={false} width={40} />
      <Tooltip
        contentStyle={{
          background: "var(--popover)",
          border: "1px solid var(--border)",
          borderRadius: 10,
          color: "var(--popover-foreground)",
          fontSize: 12,
        }}
      />
      <Legend wrapperStyle={{ fontSize: 12 }} />
    </>
  );
}

export function LineChart({ data, series, xKey = "x", height, title = "Line chart", className, smooth }: SeriesChartProps) {
  return (
    <Frame title={title} height={height} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <RLineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <Axes xKey={xKey} />
          {series.map((s, i) => (
            <RLine key={s.key} type={smooth === false ? "linear" : "monotone"} dataKey={s.key} name={s.label ?? s.key} stroke={colorOf(s, i)} strokeWidth={2} dot={false} activeDot={{ r: 3 }} />
          ))}
        </RLineChart>
      </ResponsiveContainer>
    </Frame>
  );
}

/** Step line: values hold until the next point (state changes over time). */
export function StepLineChart({ data, series, xKey = "x", height, title = "Step line", className }: SeriesChartProps) {
  return (
    <Frame title={title} height={height} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <RLineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <Axes xKey={xKey} />
          {series.map((s, i) => (
            <RLine key={s.key} type="stepAfter" dataKey={s.key} name={s.label ?? s.key} stroke={colorOf(s, i)} strokeWidth={2} dot={false} activeDot={{ r: 3 }} />
          ))}
        </RLineChart>
      </ResponsiveContainer>
    </Frame>
  );
}

export function AreaChart({ data, series, xKey = "x", height, title = "Area chart", className, stacked }: SeriesChartProps) {
  return (
    <Frame title={title} height={height} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <RAreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} stackOffset={stacked ? "expand" : undefined}>
          <Axes xKey={xKey} />
          {series.map((s, i) => {
            const c = colorOf(s, i);
            return (
              <RArea key={s.key} type="monotone" dataKey={s.key} name={s.label ?? s.key} stroke={c} fill={c} fillOpacity={0.25} strokeWidth={2} stackId={stacked ? "1" : undefined} />
            );
          })}
        </RAreaChart>
      </ResponsiveContainer>
    </Frame>
  );
}

/** Band between two bounds per point (forecast ranges, confidence). */
export function AreaRangeChart({
  data,
  lowKey,
  highKey,
  midKey,
  xKey = "x",
  title = "Area range",
  height = 260,
  className,
}: {
  data: ChartDatum[];
  lowKey: string;
  highKey: string;
  midKey?: string;
  xKey?: string;
  title?: string;
  height?: number;
  className?: string;
}) {
  const rows = data.map((d) => ({
    x: d[xKey],
    [lowKey]: d[lowKey],
    [highKey]: d[highKey],
    range: Number(d[highKey] ?? 0) - Number(d[lowKey] ?? 0),
    ...(midKey ? { [midKey]: d[midKey] } : {}),
  }));
  return (
    <Frame title={title} height={height} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <RAreaChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="x" tick={AXIS_TICK} axisLine={{ stroke: "var(--border)" }} tickLine={false} />
          <YAxis tick={AXIS_TICK} axisLine={false} tickLine={false} width={40} domain={["auto", "auto"]} />
          <Tooltip
            contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--popover-foreground)", fontSize: 12 }}
            formatter={(value, name) => {
              const v = Number(value ?? 0);
              const n = String(name);
              if (n === "range") return [v, "span"];
              return [v, n === lowKey ? "low" : n === highKey ? "high" : n];
            }}
          />
          <RArea type="monotone" dataKey={highKey} stackId="1" stroke="none" fill="transparent" legendType="none" tooltipType="none" />
          <RArea type="monotone" dataKey="range" stackId="1" stroke={PALETTE[0]} fill={PALETTE[0]} fillOpacity={0.3} name="range" />
          {midKey && <RLine type="monotone" dataKey={midKey} stroke={PALETTE[0]} strokeWidth={2} dot={false} name={midKey} />}
        </RAreaChart>
      </ResponsiveContainer>
    </Frame>
  );
}

/** Vertical columns (categories on X). */
export function ColumnChart({ data, series, xKey = "x", height, title = "Column chart", className, stacked }: SeriesChartProps) {
  return (
    <Frame title={title} height={height} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <RBarChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <Axes xKey={xKey} />
          {series.map((s, i) => (
            <RBar key={s.key} dataKey={s.key} name={s.label ?? s.key} fill={colorOf(s, i)} radius={[4, 4, 0, 0]} stackId={stacked ? "1" : undefined} maxBarSize={42} />
          ))}
        </RBarChart>
      </ResponsiveContainer>
    </Frame>
  );
}

/** Horizontal bars (categories on Y). */
export function BarChart({ data, series, xKey = "x", height, title = "Bar chart", className, stacked }: SeriesChartProps) {
  return (
    <Frame title={title} height={height} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <RBarChart data={data} layout="vertical" margin={{ top: 4, right: 12, bottom: 0, left: 8 }}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" horizontal={false} />
          <XAxis type="number" tick={AXIS_TICK} axisLine={false} tickLine={false} />
          <YAxis type="category" dataKey={xKey} tick={AXIS_TICK} axisLine={{ stroke: "var(--border)" }} tickLine={false} width={90} />
          <Tooltip
            cursor={{ fill: "var(--accent)", opacity: 0.5 }}
            contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--popover-foreground)", fontSize: 12 }}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          {series.map((s, i) => (
            <RBar key={s.key} dataKey={s.key} name={s.label ?? s.key} fill={colorOf(s, i)} radius={[0, 4, 4, 0]} stackId={stacked ? "1" : undefined} maxBarSize={26} />
          ))}
        </RBarChart>
      </ResponsiveContainer>
    </Frame>
  );
}

interface SliceDatum {
  name: string;
  value: number;
  color?: string;
}

export function PieChart({ data, height = 260, title = "Pie chart", className }: { data: SliceDatum[]; height?: number; title?: string; className?: string }) {
  return (
    <Frame title={title} height={height} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <RPieChart>
          <Tooltip
            contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--popover-foreground)", fontSize: 12 }}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <RPie data={data} dataKey="value" nameKey="name" outerRadius="78%" stroke="var(--background)" strokeWidth={2}>
            {data.map((d, i) => (
              <Cell key={d.name} fill={d.color ?? PALETTE[i % PALETTE.length]} />
            ))}
          </RPie>
        </RPieChart>
      </ResponsiveContainer>
    </Frame>
  );
}

export function DonutChart({ data, height = 260, title = "Donut chart", centerLabel, centerValue, className }: { data: SliceDatum[]; height?: number; title?: string; centerLabel?: string; centerValue?: string; className?: string }) {
  return (
    <Frame title={title} height={height} className={className}>
      <div className="relative h-full w-full">
        <ResponsiveContainer width="100%" height="100%">
          <RPieChart>
            <Tooltip
              contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--popover-foreground)", fontSize: 12 }}
            />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <RPie data={data} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="82%" stroke="var(--background)" strokeWidth={2} paddingAngle={2} cornerRadius={4}>
              {data.map((d, i) => (
                <Cell key={d.name} fill={d.color ?? PALETTE[i % PALETTE.length]} />
              ))}
            </RPie>
          </RPieChart>
        </ResponsiveContainer>
        {(centerLabel || centerValue) && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center" aria-hidden>
            {centerValue && <span className="text-xl font-semibold tabular-nums">{centerValue}</span>}
            {centerLabel && <span className="text-muted-foreground text-[length:var(--t-11)]">{centerLabel}</span>}
          </div>
        )}
      </div>
    </Frame>
  );
}

export function RadialBarChart({ data, height = 260, title = "Radial bars", className }: { data: SliceDatum[]; height?: number; title?: string; className?: string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <Frame title={title} height={height} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <RRadialBarChart cx="50%" cy="50%" innerRadius="18%" outerRadius="92%" barSize={14} data={data.map((d, i) => ({ ...d, fill: d.color ?? PALETTE[i % PALETTE.length], pct: Math.round((d.value / max) * 100) }))}>
          <PolarAngleAxis type="number" domain={[0, max]} angleAxisId={0} tick={false} />
          <RadialBar background={{ fill: "var(--muted)" }} dataKey="value" angleAxisId={0} cornerRadius={7} />
          <Tooltip
            contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--popover-foreground)", fontSize: 12 }}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
        </RRadialBarChart>
      </ResponsiveContainer>
    </Frame>
  );
}

export function RadarChart({ data, series, angleKey = "x", height = 280, title = "Radar chart", className }: { data: ChartDatum[]; series: SeriesDef[]; angleKey?: string; height?: number; title?: string; className?: string }) {
  return (
    <Frame title={title} height={height} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <RRadarChart data={data} margin={{ top: 12, right: 24, bottom: 12, left: 24 }}>
          <PolarGrid stroke="var(--border)" />
          <PolarAngleAxis dataKey={angleKey} tick={AXIS_TICK} />
          <PolarRadiusAxis tick={AXIS_TICK} axisLine={false} tickCount={5} />
          <Tooltip
            contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--popover-foreground)", fontSize: 12 }}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          {series.map((s, i) => {
            const c = colorOf(s, i);
            return <RRadar key={s.key} dataKey={s.key} name={s.label ?? s.key} stroke={c} fill={c} fillOpacity={0.22} strokeWidth={2} />;
          })}
        </RRadarChart>
      </ResponsiveContainer>
    </Frame>
  );
}

export function ScatterChart({
  points,
  xKey = "x",
  yKey = "y",
  sizeKey,
  series,
  height = 280,
  title = "Scatter chart",
  className,
}: {
  points: ChartDatum[];
  xKey?: string;
  yKey?: string;
  sizeKey?: string;
  series?: SeriesDef[];
  height?: number;
  title?: string;
  className?: string;
}) {
  return (
    <Frame title={title} height={height} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <RScatterChart margin={{ top: 12, right: 16, bottom: 4, left: 0 }}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
          <XAxis type="number" dataKey={xKey} name="X" tick={AXIS_TICK} axisLine={{ stroke: "var(--border)" }} tickLine={false} />
          <YAxis type="number" dataKey={yKey} name="Y" tick={AXIS_TICK} axisLine={false} tickLine={false} width={44} />
          {sizeKey && <ZAxis type="number" dataKey={sizeKey} range={[60, 420]} name="Size" />}
          <Tooltip
            cursor={{ strokeDasharray: "3 3", stroke: "var(--border)" }}
            contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--popover-foreground)", fontSize: 12 }}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <RScatter name={series?.[0]?.label ?? "Points"} data={points} fill={series?.[0]?.color ?? PALETTE[1]} fillOpacity={0.72} stroke="var(--background)" strokeWidth={1} />
        </RScatterChart>
      </ResponsiveContainer>
    </Frame>
  );
}

/** Bubble chart = scatter with a size channel. */
export function BubbleChart(props: Parameters<typeof ScatterChart>[0] & { sizeKey: string }) {
  return <ScatterChart title="Bubble chart" {...props} />;
}

export interface SankeyData {
  nodes: Array<{ name: string }>;
  links: Array<{ source: number; target: number; value: number }>;
}

export function SankeyChart({ data, height = 300, title = "Sankey diagram", className }: { data: SankeyData; height?: number; title?: string; className?: string }) {
  return (
    <Frame title={title} height={height} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <RSankey
          data={data}
          node={{ stroke: "var(--border)", strokeWidth: 1 }}
          link={{ stroke: PALETTE[1], strokeOpacity: 0.28 }}
          nodePadding={18}
          margin={{ top: 8, right: 90, bottom: 8, left: 8 }}
        >
          <Tooltip
            contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--popover-foreground)", fontSize: 12 }}
          />
        </RSankey>
      </ResponsiveContainer>
    </Frame>
  );
}

export interface TreemapNode {
  name: string;
  value?: number;
  children?: TreemapNode[];
}

export function TreemapChart({ data, height = 300, title = "Treemap", className }: { data: TreemapNode[]; height?: number; title?: string; className?: string }) {
  return (
    <Frame title={title} height={height} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <RTreemap
          data={data as never}
          dataKey="value"
          stroke="var(--background)"
          content={({ depth, x, y, width, height: h, name, value, index }) => {
            if (depth === 0 || !width || !h) return <g />;
            const fill = PALETTE[(index ?? 0) % PALETTE.length];
            return (
              <g>
                <rect x={x} y={y} width={width} height={h} rx={3} fill={fill} fillOpacity={depth === 1 ? 0.9 : 0.55} stroke="var(--background)" strokeWidth={1.5} />
                {width > 64 && h > 28 && (
                  <>
                    <text x={x + 8} y={y + 18} fill="var(--primary-foreground)" fontSize={12} fontWeight={600}>{name}</text>
                    <text x={x + 8} y={y + 34} fill="var(--primary-foreground)" opacity={0.75} fontSize={11}>{value?.toLocaleString()}</text>
                  </>
                )}
              </g>
            );
          }}
        >
          <Tooltip
            contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--popover-foreground)", fontSize: 12 }}
            formatter={(value, name) => [Number(value ?? 0).toLocaleString(), String(name)]}
          />
        </RTreemap>
      </ResponsiveContainer>
    </Frame>
  );
}

/* ————————————————————————— custom SVG helpers ——————————————————————————— */

const W = 600;
const H = 280;
const PAD = { l: 44, r: 12, t: 14, b: 26 };

function useScales(allValues: number[], count: number) {
  const min = Math.min(...allValues, 0);
  const max = Math.max(...allValues, 1);
  const span = max - min || 1;
  const x = (i: number) => PAD.l + (count <= 1 ? (W - PAD.l - PAD.r) / 2 : (i / (count - 1)) * (W - PAD.l - PAD.r));
  const y = (v: number) => PAD.t + (1 - (v - min) / span) * (H - PAD.t - PAD.b);
  return { x, y, min, max };
}

function smoothPath(pts: Array<{ x: number; y: number }>): string {
  if (pts.length < 2) return pts.length ? `M${pts[0]!.x},${pts[0]!.y}` : "";
  let d = `M${pts[0]!.x},${pts[0]!.y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += `C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
  }
  return d;
}

function SvgFrame({
  title,
  labels,
  className,
  children,
  describe,
}: {
  title: string;
  labels?: string[];
  className?: string;
  children: React.ReactNode;
  describe?: string;
}) {
  return (
    <Frame title={title} height={undefined} className={className} describe={describe}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        <line x1={PAD.l} y1={H - PAD.b} x2={W - PAD.r} y2={H - PAD.b} stroke="var(--border)" />
        <line x1={PAD.l} y1={PAD.t} x2={PAD.l} y2={H - PAD.b} stroke="var(--border)" />
        {labels?.map((label, i) => {
          const n = labels.length;
          const x = n <= 1 ? (PAD.l + W - PAD.r) / 2 : PAD.l + (i / (n - 1)) * (W - PAD.l - PAD.r);
          return (
            <text key={i} x={x} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--muted-foreground)">
              {label}
            </text>
          );
        })}
        {children}
      </svg>
    </Frame>
  );
}

/** Streamgraph: stacked smoothed flows around a wiggle baseline. */
export function StreamgraphChart({
  data,
  series,
  xKey = "x",
  title = "Streamgraph",
  className,
}: {
  data: ChartDatum[];
  series: SeriesDef[];
  xKey?: string;
  title?: string;
  className?: string;
}) {
  const layers = series.map((s) => data.map((d) => Number(d[s.key] ?? 0)));
  const totals = data.map((_, i) => layers.reduce((sum, layer) => sum + (layer[i] ?? 0), 0));
  const maxTotal = Math.max(...totals, 1);
  const innerW = W - PAD.l - PAD.r;
  const innerH = H - PAD.t - PAD.b;
  const xAt = (i: number) => PAD.l + (data.length <= 1 ? innerW / 2 : (i / (data.length - 1)) * innerW);
  const yAt = (v: number) => PAD.t + (1 - v / maxTotal) * innerH;
  let offset = 0;
  const bands = layers.map((layer, si) => {
    const lower = data.map((_, i) => (totals[i]! - offset) / 2);
    const pathTop = layer.map((v, i) => ({ x: xAt(i), y: yAt((totals[i]! - offset) / 2 + v) }));
    const pathBot = layer.map((_, i) => ({ x: xAt(i), y: yAt((totals[i]! - offset) / 2) })).reverse();
    offset += layer.reduce((a, b) => a + b, 0) > 0 ? 0 : 0;
    return { d: `${smoothPath(pathTop)}L${pathBot.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join("L")}Z`, color: colorOf(series[si]!, si), label: series[si]!.label ?? series[si]!.key, lower0: 0, _unused: lower };
  });
  // Recompute with correct cumulative offsets (each layer sits on the previous).
  let cum = data.map(() => 0);
  const fixed = layers.map((layer, si) => {
    const start = cum.map((c) => c);
    cum = cum.map((c, i) => c + (layer[i] ?? 0));
    const top = layer.map((v, i) => ({ x: xAt(i), y: yAt((totals[i]! - (start[i]! + v)) / 2 + v) }));
    const bot = layer.map((_, i) => ({ x: xAt(i), y: yAt((totals[i]! - start[i]!) / 2) })).reverse();
    return { d: `${smoothPath(top)}L${bot.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join("L")}Z`, color: colorOf(series[si]!, si), label: series[si]!.label ?? series[si]!.key };
  });
  void bands;
  return (
    <SvgFrame title={title} className={className} labels={data.map((d) => String(d[xKey] ?? ""))} describe={`${title}: ${fixed.map((f) => f.label).join(", ")}`}>
      {fixed.map((band, i) => (
        <path key={i} d={band.d} fill={band.color} fillOpacity={0.72} stroke="var(--background)" strokeWidth={1}>
          <title>{band.label}</title>
        </path>
      ))}
    </SvgFrame>
  );
}

/** Horizon chart: a single series folded into layered bands. */
export function HorizonChart({
  data,
  seriesKey = "y",
  xKey = "x",
  bands = 4,
  title = "Horizon chart",
  className,
}: {
  data: ChartDatum[];
  seriesKey?: string;
  xKey?: string;
  bands?: number;
  title?: string;
  className?: string;
}) {
  const values = data.map((d) => Number(d[seriesKey] ?? 0));
  const { x, y, min, max } = useScales(values, data.length);
  const mid = (min + max) / 2;
  const span = (max - min) || 1;
  const slices = Array.from({ length: bands }, (_, b) => {
    const lo = min + (span * b) / bands;
    const top = smoothPath(values.map((v, i) => ({ x: x(i), y: y(Math.max(lo, Math.min(v, lo + span / bands))) })));
    const bot = smoothPath(values.map((v, i) => ({ x: x(i), y: y(Math.max(lo, Math.min(v, lo + span / bands))) })).reverse());
    void top; void bot;
    const upper = values.map((v, i) => ({ x: x(i), y: y(Math.max(lo, Math.min(v, lo + span / bands))) }));
    const lower = values.map((v, i) => ({ x: x(i), y: y(Math.max(lo, Math.min(v, lo + span / bands))) })).reverse();
    return { d: `${smoothPath(upper)}L${lower.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join("L")}Z`, opacity: 0.25 + (b / Math.max(1, bands - 1)) * 0.65 };
  });
  return (
    <SvgFrame title={title} className={className} labels={data.map((d) => String(d[xKey] ?? ""))} describe={`${title}: ${seriesKey} folded into ${bands} bands`}>
      {slices.map((s, i) => (
        <path key={i} d={s.d} fill={PALETTE[0]} fillOpacity={s.opacity} stroke="none" />
      ))}
      <line x1={PAD.l} y1={y(mid)} x2={W - PAD.r} y2={y(mid)} stroke="var(--muted-foreground)" strokeDasharray="4 4" opacity={0.6} />
    </SvgFrame>
  );
}

/** Gauge: a value arc against a min–max scale. */
export function GaugeChart({
  value,
  min = 0,
  max = 100,
  thresholds,
  unit,
  title = "Gauge",
  className,
}: {
  value: number;
  min?: number;
  max?: number;
  thresholds?: Array<{ at: number; color?: string; label: string }>;
  unit?: string;
  title?: string;
  className?: string;
}) {
  const cx = W / 2;
  const cy = 210;
  const r = 150;
  const angle = (v: number) => Math.PI + (Math.PI * (Math.min(max, Math.max(min, v)) - min)) / (max - min || 1);
  const polar = (rad: number, a: number) => ({ x: cx + rad * Math.cos(a), y: cy + rad * Math.sin(a) });
  const arc = (rad: number, a0: number, a1: number) => {
    const p0 = polar(rad, a0);
    const p1 = polar(rad, a1);
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return `M${p0.x.toFixed(1)},${p0.y.toFixed(1)} A${rad},${rad} 0 ${large} 1 ${p1.x.toFixed(1)},${p1.y.toFixed(1)}`;
  };
  const va = angle(value);
  const needle = polar(r - 34, va);
  const zones = thresholds && thresholds.length > 0
    ? thresholds
    : [{ at: min, label: "low" }, { at: (min + max) / 2, color: PALETTE[1], label: "mid" }, { at: max, color: PALETTE[3], label: "high" }];
  return (
    <figure className={cn("w-full", className)} role="img" aria-label={`${title}: ${value}${unit ?? ""} on a ${min} to ${max} scale`}>
      <figcaption className="text-muted-foreground pb-1 text-[length:var(--t-12)] font-medium">{title}</figcaption>
      <svg viewBox={`0 0 ${W} 240`} className="h-auto w-full">
        {zones.map((z, i) => {
          const next = zones[i + 1];
          const a0 = angle(z.at);
          const a1 = next ? angle(next.at) : angle(max);
          return <path key={i} d={arc(r, a0, a1)} fill="none" stroke={z.color ?? PALETTE[i % PALETTE.length]} strokeWidth={16} opacity={0.75} />;
        })}
        <path d={arc(r, Math.PI, va)} fill="none" stroke="var(--foreground)" strokeWidth={4} strokeLinecap="round" />
        <line x1={cx} y1={cy} x2={needle.x} y2={needle.y} stroke="var(--foreground)" strokeWidth={3} strokeLinecap="round" />
        <circle cx={cx} cy={cy} r={8} fill="var(--foreground)" />
        <text x={cx} y={cy + 42} textAnchor="middle" fontSize={26} fontWeight={600} fill="var(--foreground)">
          {value.toLocaleString()}{unit && <tspan fontSize={14} fill="var(--muted-foreground)"> {unit}</tspan>}
        </text>
        <text x={cx - r} y={cy + 18} fontSize={12} fill="var(--muted-foreground)">{min.toLocaleString()}</text>
        <text x={cx + r} y={cy + 18} textAnchor="end" fontSize={12} fill="var(--muted-foreground)">{max.toLocaleString()}</text>
      </svg>
    </figure>
  );
}

/** Concentric radial heatmap (rings = groups, segments = periods). */
export function RadialHeatmapChart({
  groups,
  values,
  title = "Radial heatmap",
  className,
}: {
  groups: string[];
  values: number[][];
  title?: string;
  className?: string;
}) {
  const max = Math.max(1, ...values.flat());
  const cx = W / 2;
  const cy = H / 2;
  const maxR = 118;
  const ringW = maxR / Math.max(1, groups.length);
  const segAngle = (Math.PI * 2) / Math.max(1, values[0]?.length ?? 1);
  const sector = (r0: number, r1: number, a0: number, a1: number) => {
    const p = (r: number, a: number) => `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return `M${p(r0, a0)}L${p(r1, a0)}A${r1},${r1} 0 ${large} 1 ${p(r1, a1)}L${p(r0, a1)}A${r0},${r0} 0 ${1 - large} 0 ${p(r0, a0)}Z`;
  };
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${groups.join(", ")}`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {groups.map((g, gi) => {
          const r1 = maxR - gi * ringW;
          const r0 = Math.max(6, r1 - ringW + 2);
          return (values[gi] ?? []).map((v, si) => (
            <path
              key={`${g}-${si}`}
              d={sector(r0, r1, -Math.PI / 2 + si * segAngle + 0.01, -Math.PI / 2 + (si + 1) * segAngle - 0.01)}
              fill={PALETTE[0]}
              fillOpacity={0.18 + (v / max) * 0.78}
              stroke="var(--background)"
              strokeWidth={0.7}
            >
              <title>{`${g} · segment ${si + 1}: ${v}`}</title>
            </path>
          ));
        })}
        {groups.map((g, gi) => {
          const r = maxR - gi * ringW - ringW / 2;
          return (
            <text key={g} x={cx + r + 10} y={cy - r + 4} fontSize={11} fill="var(--muted-foreground)">
              {g}
            </text>
          );
        })}
      </svg>
    </Frame>
  );
}

/** Gradient-filled line/area: the fill fades with height (accent surfaces). */
export function LinearGradientChart({
  data,
  series,
  xKey = "x",
  title = "Gradient area",
  className,
}: {
  data: ChartDatum[];
  series: SeriesDef[];
  xKey?: string;
  title?: string;
  className?: string;
}) {
  const gradientId = React.useId().replace(/[:]/g, "");
  return (
    <Frame title={title} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <RAreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <defs>
            {series.map((s, i) => (
              <linearGradient key={s.key} id={`${gradientId}-${i}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={colorOf(s, i)} stopOpacity={0.55} />
                <stop offset="100%" stopColor={colorOf(s, i)} stopOpacity={0.04} />
              </linearGradient>
            ))}
          </defs>
          <Axes xKey={xKey} />
          {series.map((s, i) => (
            <RArea key={s.key} type="monotone" dataKey={s.key} name={s.label ?? s.key} stroke={colorOf(s, i)} strokeWidth={2} fill={`url(#${gradientId}-${i})`} />
          ))}
        </RAreaChart>
      </ResponsiveContainer>
    </Frame>
  );
}

/** Parallel coordinates: each polyline is one observation across dimensions. */
export function ParallelCoordinatesChart({
  dimensions,
  rows,
  colorKey,
  title = "Parallel coordinates",
  className,
}: {
  dimensions: string[];
  rows: Array<Record<string, string | number>>;
  colorKey?: string;
  title?: string;
  className?: string;
}) {
  const ranges = dimensions.map((d) => {
    const vals = rows.map((r) => Number(r[d] ?? 0));
    return { min: Math.min(...vals), max: Math.max(...vals) };
  });
  const cats = colorKey ? [...new Set(rows.map((x) => String(x[colorKey] ?? "")))] : [];
  const xAt = (i: number) => PAD.l + (dimensions.length <= 1 ? (W - PAD.l - PAD.r) / 2 : (i / (dimensions.length - 1)) * (W - PAD.l - PAD.r));
  const yAt = (dim: number, v: number) => {
    const { min, max } = ranges[dim]!;
    return PAD.t + (1 - (v - min) / (max - min || 1)) * (H - PAD.t - PAD.b);
  };
  const colorIndex = (r: Record<string, string | number>) =>
    colorKey ? Math.max(0, cats.indexOf(String(r[colorKey] ?? ""))) : 0;
  return (
    <SvgFrame title={title} className={className} labels={dimensions} describe={`${title}: ${rows.length} rows across ${dimensions.join(", ")}`}>
      {dimensions.map((_, i) => (
        <line key={i} x1={xAt(i)} y1={PAD.t} x2={xAt(i)} y2={H - PAD.b} stroke="var(--border)" />
      ))}
      {rows.map((r, ri) => (
        <polyline
          key={ri}
          points={dimensions.map((d, i) => `${xAt(i)},${yAt(i, Number(r[d] ?? 0)).toFixed(1)}`).join(" ")}
          fill="none"
          stroke={PALETTE[colorIndex(r) % PALETTE.length]}
          strokeOpacity={0.55}
          strokeWidth={1.4}
        >
          <title>{dimensions.map((d) => `${d}: ${r[d]}`).join(" · ")}</title>
        </polyline>
      ))}
    </SvgFrame>
  );
}

/* ————————————————————————— statistical family ——————————————————————————— */

export interface DistributionRow {
  label: string;
  values: number[];
  color?: string;
}

const statsOf = (vals: number[]) => {
  const sorted = [...vals].sort((a, b) => a - b);
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * sorted.length)))] ?? 0;
  const mean = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
  const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, vals.length));
  return { min: sorted[0] ?? 0, q1: q(0.25), median: q(0.5), q3: q(0.75), max: sorted[sorted.length - 1] ?? 0, mean, sd };
};

function kdePoints(vals: number[], min: number, max: number, n = 24): Array<{ x: number; y: number }> {
  if (vals.length === 0) return [];
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length) || 1;
  const bw = Math.max(sd * 0.45, (max - min) / 40 || 1);
  const pts: Array<{ x: number; y: number }> = [];
  let peak = 0;
  for (let i = 0; i <= n; i++) {
    const x = min + ((max - min) * i) / n;
    let dens = 0;
    for (const v of vals) {
      const z = (x - v) / bw;
      dens += Math.exp(-(z * z) / 2);
    }
    dens /= vals.length * bw * Math.sqrt(2 * Math.PI);
    peak = Math.max(peak, dens);
    pts.push({ x, y: dens });
  }
  return pts.map((p) => ({ x: p.x, y: peak > 0 ? p.y / peak : 0 }));
}

export function HistogramChart({
  data,
  bins = 12,
  title = "Histogram",
  className,
  color,
}: {
  data: number[];
  bins?: number;
  title?: string;
  className?: string;
  color?: string;
}) {
  const min = Math.min(...data, 0);
  const max = Math.max(...data, min + 1);
  const width = (max - min) / Math.max(1, bins);
  const counts = Array.from({ length: bins }, () => 0);
  for (const v of data) {
    const idx = Math.min(bins - 1, Math.max(0, Math.floor((v - min) / width)));
    counts[idx] = (counts[idx] ?? 0) + 1;
  }
  const cmax = Math.max(...counts, 1);
  const rows = counts.map((c, i) => ({ x: (min + i * width).toFixed(1), count: c }));
  return (
    <Frame title={title} className={className} describe={`${title}: ${data.length} values in ${bins} bins`}>
      <ResponsiveContainer width="100%" height="100%">
        <RBarChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} barCategoryGap="12%">
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="x" tick={AXIS_TICK} axisLine={{ stroke: "var(--border)" }} tickLine={false} />
          <YAxis tick={AXIS_TICK} axisLine={false} tickLine={false} width={36} domain={[0, Math.ceil(cmax * 1.1)]} />
          <Tooltip
            contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--popover-foreground)", fontSize: 12 }}
            labelFormatter={(l) => `from ${String(l)}`}
          />
          <RBar dataKey="count" fill={color ?? PALETTE[1]} radius={[4, 4, 0, 0]} />
        </RBarChart>
      </ResponsiveContainer>
    </Frame>
  );
}

export function BoxPlotChart({ data, title = "Box plots", className }: { data: DistributionRow[]; title?: string; className?: string }) {
  const all = data.flatMap((d) => d.values);
  const { y } = useScales(all.length ? all : [0, 1], data.length);
  const innerW = W - PAD.l - PAD.r;
  const slot = innerW / Math.max(1, data.length);
  return (
    <SvgFrame title={title} className={className} labels={data.map((d) => d.label)} describe={`${data.length} distributions: ${data.map((d) => d.label).join(", ")}`}>
      {data.map((row, i) => {
        const s = statsOf(row.values);
        const cx = PAD.l + slot * i + slot / 2;
        const bw = Math.min(64, slot * 0.55);
        const col = row.color ?? PALETTE[i % PALETTE.length];
        return (
          <g key={row.label}>
            <line x1={cx} y1={y(s.min)} x2={cx} y2={y(s.max)} stroke={col} strokeWidth={1.6} />
            <rect x={cx - bw / 2} y={y(s.q3)} width={bw} height={Math.max(1, y(s.q1) - y(s.q3))} rx={4} fill={col} fillOpacity={0.35} stroke={col} strokeWidth={1.6}>
              <title>{`${row.label}: min ${s.min.toFixed(1)}, Q1 ${s.q1.toFixed(1)}, median ${s.median.toFixed(1)}, Q3 ${s.q3.toFixed(1)}, max ${s.max.toFixed(1)}`}</title>
            </rect>
            <line x1={cx - bw / 2} y1={y(s.median)} x2={cx + bw / 2} y2={y(s.median)} stroke="var(--foreground)" strokeWidth={2.4} />
            <circle cx={cx} cy={y(s.mean)} r={3.4} fill="var(--background)" stroke={col} strokeWidth={1.8} />
          </g>
        );
      })}
    </SvgFrame>
  );
}

export function ViolinPlotChart({ data, title = "Violin plots", className }: { data: DistributionRow[]; title?: string; className?: string }) {
  const all = data.flatMap((d) => d.values);
  const gmin = Math.min(...all, 0);
  const gmax = Math.max(...all, 1);
  const { y } = useScales(all.length ? all : [0, 1], data.length);
  const innerW = W - PAD.l - PAD.r;
  const slot = innerW / Math.max(1, data.length);
  return (
    <SvgFrame title={title} className={className} labels={data.map((d) => d.label)} describe={`${data.length} kernel-density violins`}>
      {data.map((row, i) => {
        const dens = kdePoints(row.values, gmin, gmax);
        const cx = PAD.l + slot * i + slot / 2;
        const half = Math.min(56, slot * 0.42);
        const col = row.color ?? PALETTE[1 + (i % (PALETTE.length - 1))];
        const right = dens.map((p) => ({ x: cx + p.y * half, y: y(p.x) }));
        const left = dens.map((p) => ({ x: cx - p.y * half, y: y(p.x) })).reverse();
        const s = statsOf(row.values);
        return (
          <g key={row.label}>
            <path d={`${smoothPath(right)}L${left.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join("L")}Z`} fill={col} fillOpacity={0.38} stroke={col} strokeWidth={1.6}>
              <title>{`${row.label}: median ${s.median.toFixed(1)}, mean ${s.mean.toFixed(1)}`}</title>
            </path>
            <line x1={cx - half * 0.7} y1={y(s.median)} x2={cx + half * 0.7} y2={y(s.median)} stroke="var(--foreground)" strokeWidth={2} />
          </g>
        );
      })}
    </SvgFrame>
  );
}

/** Raincloud: half-violin + jittered points + box strip. */
export function RaincloudChart({ data, title = "Raincloud plots", className }: { data: DistributionRow[]; title?: string; className?: string }) {
  const all = data.flatMap((d) => d.values);
  const gmin = Math.min(...all, 0);
  const gmax = Math.max(...all, 1);
  const innerW = W - PAD.l - PAD.r;
  const rowH = (H - PAD.t - PAD.b) / Math.max(1, data.length);
  const xFor = (v: number) => PAD.l + ((v - gmin) / (gmax - gmin || 1)) * innerW;
  return (
    <SvgFrame title={title} className={className} labels={data.map((d) => d.label)} describe={`${data.length} rainclouds: density, points, box`}>
      {data.map((row, i) => {
        const dens = kdePoints(row.values, gmin, gmax);
        const base = PAD.t + i * rowH + rowH * 0.72;
        const col = row.color ?? PALETTE[1 + (i % (PALETTE.length - 1))];
        const s = statsOf(row.values);
        const jitter = (seed: number) => {
          const x = Math.sin(seed * 127.1 + i * 311.7) * 43758.5453;
          return x - Math.floor(x);
        };
        return (
          <g key={row.label}>
            <path
              d={
                dens.map((p, di) => `${di === 0 ? "M" : "L"}${xFor(p.x).toFixed(1)},${(base - p.y * rowH * 0.6).toFixed(1)}`).join(" ") +
                `L${(PAD.l + innerW).toFixed(1)},${base}L${PAD.l},${base}Z`
              }
              fill={col}
              fillOpacity={0.3}
              stroke={col}
              strokeWidth={1.4}
            >
              <title>{row.label}</title>
            </path>
            {row.values.slice(0, 60).map((v, vi) => (
              <circle key={vi} cx={xFor(v)} cy={base + 6 + jitter(vi) * (rowH * 0.12)} r={2.4} fill={col} fillOpacity={0.75} />
            ))}
            <rect x={xFor(s.q1)} y={base + rowH * 0.16} width={Math.max(2, xFor(s.q3) - xFor(s.q1))} height={5} rx={2.5} fill={col} />
            <line x1={xFor(s.median)} y1={base + rowH * 0.12} x2={xFor(s.median)} y2={base + rowH * 0.24} stroke="var(--foreground)" strokeWidth={2} />
          </g>
        );
      })}
    </SvgFrame>
  );
}

/** Ridgeline (joyplot): overlapping density ridges. */
export function RidgelineChart({ data, title = "Ridgeline", className }: { data: DistributionRow[]; title?: string; className?: string }) {
  const all = data.flatMap((d) => d.values);
  const gmin = Math.min(...all, 0);
  const gmax = Math.max(...all, 1);
  const innerW = W - PAD.l - PAD.r;
  const rowH = (H - PAD.t - PAD.b) / Math.max(1, data.length);
  return (
    <SvgFrame title={title} className={className} labels={data.map((d) => d.label)} describe={`${data.length} overlapping density ridges`}>
      {data.map((row, i) => {
        const dens = kdePoints(row.values, gmin, gmax);
        const base = PAD.t + (i + 1) * rowH - 6;
        const col = row.color ?? PALETTE[i % PALETTE.length];
        const top = dens.map((p) => ({ x: PAD.l + ((p.x - gmin) / (gmax - gmin || 1)) * innerW, y: base - p.y * rowH * 1.15 }));
        const bot = dens.map((p) => ({ x: PAD.l + ((p.x - gmin) / (gmax - gmin || 1)) * innerW, y: base })).reverse();
        return (
          <path key={row.label} d={`${smoothPath(top)}L${bot.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join("L")}Z`} fill={col} fillOpacity={0.5} stroke={col} strokeWidth={1.4}>
            <title>{row.label}</title>
          </path>
        );
      })}
    </SvgFrame>
  );
}

/** Beeswarm: jittered dots stacked so equal values don't overlap. */
export function BeeswarmChart({ data, title = "Beeswarm", className }: { data: DistributionRow[]; title?: string; className?: string }) {
  const all = data.flatMap((d) => d.values);
  const innerW = W - PAD.l - PAD.r;
  const slot = innerW / Math.max(1, data.length);
  const gmin = Math.min(...all, 0);
  const gmax = Math.max(...all, 1);
  const spine = (v: number) => PAD.t + (1 - (v - gmin) / (gmax - gmin || 1)) * (H - PAD.t - PAD.b);
  return (
    <SvgFrame title={title} className={className} labels={data.map((d) => d.label)} describe={`${data.length} swarms of points`}>
      {data.map((row, i) => {
        const cx = PAD.l + slot * i + slot / 2;
        const placed = row.values.map((v) => ({ v, y: spine(v) }));
        const r = 3.2;
        const sorted = [...placed].sort((a, b) => a.y - b.y);
        const cols: Array<{ x: number; y: number }> = [];
        for (const p of sorted) {
          let dy = 0;
          let chosen = { x: cx, y: p.y };
          for (let attempt = 0; attempt < 24; attempt++) {
            const cand = { x: cx + (attempt % 2 === 0 ? 1 : -1) * Math.ceil(attempt / 2) * (r * 1.7), y: p.y + dy };
            if (!cols.some((c) => Math.hypot(c.x - cand.x, c.y - cand.y) < r * 1.9)) { chosen = cand; break; }
            dy += r * 0.9 * (attempt % 2 === 0 ? 1 : -1);
            chosen = cand;
          }
          cols.push(chosen);
        }
        const col = row.color ?? PALETTE[1 + (i % (PALETTE.length - 1))];
        const s = statsOf(row.values);
        return (
          <g key={row.label}>
            <line x1={cx} y1={PAD.t} x2={cx} y2={H - PAD.b} stroke="var(--border)" />
            {cols.map((c, ci) => (
              <circle key={ci} cx={c.x} cy={c.y} r={r} fill={col} fillOpacity={0.72} stroke="var(--background)" strokeWidth={0.6} />
            ))}
            <line x1={cx - slot * 0.32} y1={spine(s.median)} x2={cx + slot * 0.32} y2={spine(s.median)} stroke="var(--foreground)" strokeWidth={2}>
              <title>{`${row.label}: median ${s.median.toFixed(1)}`}</title>
            </line>
          </g>
        );
      })}
    </SvgFrame>
  );
}

/** Density strip: kerned density as a single inked band per group. */
export function DensityStripChart({ data, title = "Density strips", className }: { data: DistributionRow[]; title?: string; className?: string }) {
  const all = data.flatMap((d) => d.values);
  const gmin = Math.min(...all, 0);
  const gmax = Math.max(...all, 1);
  const innerW = W - PAD.l - PAD.r;
  const rowH = (H - PAD.t - PAD.b) / Math.max(1, data.length);
  return (
    <SvgFrame title={title} className={className} labels={data.map((d) => d.label)} describe={`${data.length} density bands`}>
      {data.map((row, i) => {
        const dens = kdePoints(row.values, gmin, gmax);
        const yMid = PAD.t + i * rowH + rowH / 2;
        const col = row.color ?? PALETTE[1 + (i % (PALETTE.length - 1))];
        const top = dens.map((p) => `${(PAD.l + ((p.x - gmin) / (gmax - gmin || 1)) * innerW).toFixed(1)},${(yMid - p.y * rowH * 0.62).toFixed(1)}`);
        const bot = dens.map((p) => `${(PAD.l + ((p.x - gmin) / (gmax - gmin || 1)) * innerW).toFixed(1)},${(yMid + p.y * rowH * 0.62).toFixed(1)}`).reverse();
        return (
          <path key={row.label} d={`M${top.join("L")}L${bot.join("L")}Z`} fill={col} fillOpacity={0.45} stroke={col} strokeWidth={1}>
            <title>{row.label}</title>
          </path>
        );
      })}
    </SvgFrame>
  );
}

/** Matrix heatmap with row/column labels; value in every titled cell. */
export function HeatmapChart({
  rows,
  columns,
  values,
  title = "Heatmap",
  className,
}: {
  rows: string[];
  columns: string[];
  values: number[][];
  title?: string;
  className?: string;
}) {
  const max = Math.max(1, ...values.flat());
  const cellW = (W - 150) / Math.max(1, columns.length);
  const cellH = (H - PAD.b - PAD.t) / Math.max(1, rows.length);
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${rows.length} by ${columns.length}`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {columns.map((c, ci) => (
          <text key={c} x={140 + ci * cellW + cellW / 2} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--muted-foreground)">{c}</text>
        ))}
        {rows.map((r, ri) => (
          <g key={r}>
            <text x={132} y={PAD.t + ri * cellH + cellH / 2 + 4} textAnchor="end" fontSize={11} fill="var(--muted-foreground)">{r}</text>
            {(values[ri] ?? []).map((v, ci) => (
              <rect key={ci} x={140 + ci * cellW + 1.5} y={PAD.t + ri * cellH + 1.5} width={cellW - 3} height={cellH - 3} rx={4} fill={PALETTE[0]} fillOpacity={0.12 + (v / max) * 0.85}>
                <title>{`${r} × ${columns[ci]}: ${v}`}</title>
              </rect>
            ))}
          </g>
        ))}
      </svg>
    </Frame>
  );
}

/** Contour-style heatmap naming parity. */
export function ContourHeatmapChart(props: Parameters<typeof HeatmapChart>[0]) {
  return <HeatmapChart {...props} title={props.title ?? "Contour heatmap"} />;
}

/** Calendar contribution heatmap (GitHub-style) from dated counts. */
export function CalendarHeatmapChart({
  points,
  weeks = 26,
  title = "Contribution calendar",
  className,
}: {
  points: Array<{ date: string; value: number }>;
  weeks?: number;
  title?: string;
  className?: string;
}) {
  const byDate = new Map(points.map((p) => [p.date, p.value]));
  const max = Math.max(1, ...points.map((p) => p.value));
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(today);
  start.setDate(start.getDate() - (weeks * 7 - 1) - start.getDay());
  const cell = 13;
  const gap = 3;
  const cells: Array<{ x: number; y: number; date: Date; value: number }> = [];
  for (let w = 0; w < weeks; w++) {
    for (let d = 0; d < 7; d++) {
      const date = new Date(start);
      date.setDate(start.getDate() + w * 7 + d);
      if (date > today) continue;
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      cells.push({ x: w * (cell + gap), y: d * (cell + gap), date, value: byDate.get(key) ?? 0 });
    }
  }
  const width = weeks * (cell + gap);
  const height = 7 * (cell + gap) + 16;
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${points.length} days of counts`}>
      <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full" role="presentation">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((label, d) => (
          <text key={label} x={0} y={d * (cell + gap) + cell - 2} fontSize={9} fill="var(--muted-foreground)" opacity={d % 2 === 1 ? 1 : 0.55}>{label}</text>
        ))}
        <g transform="translate(30,0)">
          {cells.map((c, i) => (
            <rect key={i} x={c.x} y={c.y} width={cell} height={cell} rx={3} fill={PALETTE[2]} fillOpacity={c.value === 0 ? 0.12 : 0.18 + (c.value / max) * 0.82} stroke="var(--background)" strokeWidth={0.5}>
              <title>{`${c.date.toDateString()}: ${c.value}`}</title>
            </rect>
          ))}
        </g>
      </svg>
    </Frame>
  );
}

/** Word cloud: font size ∝ weight. */
export function WordCloudChart({
  words,
  title = "Word cloud",
  className,
}: {
  words: Array<{ text: string; weight: number; color?: string }>;
  title?: string;
  className?: string;
}) {
  const max = Math.max(1, ...words.map((w) => w.weight));
  const minF = 13;
  const maxF = 42;
  const sorted = [...words].sort((a, b) => b.weight - a.weight);
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${words.length} terms`}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2 px-2 py-4" role="presentation">
        {sorted.map((w, i) => (
          <span
            key={w.text}
            className="font-semibold"
            style={{ fontSize: minF + (w.weight / max) * (maxF - minF), color: w.color ?? PALETTE[i % PALETTE.length], lineHeight: 1.1 }}
            title={`${w.text}: ${w.weight}`}
          >
            {w.text}
          </span>
        ))}
      </div>
    </Frame>
  );
}

/* ————————————————————————— hierarchy family ————————————————————————————— */

export interface HierarchyNode {
  name: string;
  value?: number;
  children?: HierarchyNode[];
}

function hierarchyLeaves(n: HierarchyNode): HierarchyNode[] {
  if (!n.children?.length) return [n];
  return n.children.flatMap(hierarchyLeaves);
}

function nodeTotal(n: HierarchyNode): number {
  if (!n.children?.length) return n.value ?? 1;
  return n.children.reduce((s, c) => s + nodeTotal(c), 0) || 1;
}

/** Horizontal layout: split width by value share; returns each node with x/w/depth. */
function layoutWidths(n: HierarchyNode, x: number, w: number, depth: number): Array<{ node: HierarchyNode; x: number; w: number; depth: number }> {
  const out = [{ node: n, x, w, depth }];
  if (!n.children?.length) return out;
  const total = nodeTotal(n);
  let cx = x;
  for (const c of n.children) {
    const cw = (nodeTotal(c) / total) * w;
    out.push(...layoutWidths(c, cx, cw, depth + 1));
    cx += cw;
  }
  return out;
}

/** Sunburst: concentric rings, arc ∝ value. */
export function SunburstChart({ data, title = "Sunburst", className }: { data: HierarchyNode; title?: string; className?: string }) {
  const cx = W / 2;
  const cy = H / 2 + 6;
  const maxR = 126;
  const depthOf = (n: HierarchyNode): number => (n.children?.length ? 1 + Math.max(...n.children.map(depthOf)) : 0);
  const levels = Math.max(1, depthOf(data));
  const ringW = maxR / levels;
  const arcs: Array<{ d: string; color: string; label: string }> = [];
  const walk = (n: HierarchyNode, a0: number, a1: number, depth: number, colorIdx: number) => {
    if (depth > 0) {
      const r0 = depth * ringW - ringW + 3;
      const r1 = (depth + 1) * ringW - 3;
      const p = (r: number, a: number) => `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      arcs.push({ d: `M${p(r0, a0)}L${p(r1, a0)}A${r1},${r1} 0 ${large} 1 ${p(r1, a1)}L${p(r0, a1)}A${r0},${r0} 0 ${1 - large} 0 ${p(r0, a0)}Z`, color: PALETTE[colorIdx % PALETTE.length], label: `${n.name}: ${nodeTotal(n).toLocaleString()}` });
    }
    if (!n.children?.length) return;
    let a = a0;
    n.children.forEach((c, i) => {
      const span = ((a1 - a0) * nodeTotal(c)) / nodeTotal(n);
      walk(c, a, a + span, depth + 1, depth === 0 ? i : colorIdx);
      a += span;
    });
  };
  walk(data, -Math.PI / 2, Math.PI * 1.5, 0, 0);
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${hierarchyLeaves(data).length} leaves`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {arcs.map((a, i) => (
          <path key={i} d={a.d} fill={a.color} fillOpacity={0.82} stroke="var(--background)" strokeWidth={1.2}>
            <title>{a.label}</title>
          </path>
        ))}
        <circle cx={cx} cy={cy} r={10} fill="var(--muted)" stroke="var(--border)" />
        <text x={cx} y={cy + 4} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--foreground)">{data.name}</text>
      </svg>
    </Frame>
  );
}

/** Icicle: hierarchy as stacked rectangles (top-down). */
export function IcicleChart({ data, title = "Icicle", className }: { data: HierarchyNode; title?: string; className?: string }) {
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const rects = layoutWidths(data, PAD.l, iw, 0);
  const maxDepth = Math.max(0, ...rects.map((r) => r.depth));
  const rowH = ih / (maxDepth + 1);
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${hierarchyLeaves(data).length} leaves`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {rects.map((r, i) => {
          const y = PAD.t + r.depth * rowH + 1;
          return (
            <g key={i}>
              <rect x={r.x} y={y} width={Math.max(0, r.w - 2)} height={rowH - 2} rx={3} fill={PALETTE[r.depth === 0 ? 0 : i % PALETTE.length]} fillOpacity={r.depth === 0 ? 0.95 : 0.55} stroke="var(--background)" strokeWidth={1}>
                <title>{`${r.node.name}: ${nodeTotal(r.node).toLocaleString()}`}</title>
              </rect>
              {r.w > 56 && <text x={r.x + 7} y={y + rowH / 2 + 4} fontSize={11} fontWeight={r.depth === 0 ? 600 : 500} fill="var(--primary-foreground)">{r.node.name}</text>}
            </g>
          );
        })}
      </svg>
    </Frame>
  );
}

/** Flame graph: icicle where width ∝ samples (stack traces). */
export function FlameChart({ data, title = "Flame graph", className }: { data: HierarchyNode; title?: string; className?: string }) {
  return <IcicleChart data={data} title={title} className={className} />;
}

/** Circle packing: sized circles positioned by golden-angle spiral. */
export function CirclePackingChart({ data, title = "Circle packing", className }: { data: HierarchyNode; title?: string; className?: string }) {
  const leaves = hierarchyLeaves(data);
  const total = leaves.reduce((s, l) => s + (l.value ?? 1), 0) || 1;
  const cx = W / 2;
  const cy = H / 2;
  const items = leaves.map((leaf, i) => {
    const frac = (leaf.value ?? 1) / total;
    const r = Math.max(7, Math.sqrt(frac) * 150);
    const golden = i * 2.39996;
    const dist = Math.sqrt((i + 0.5) / leaves.length) * 108;
    return { leaf, r, x: cx + Math.cos(golden) * dist, y: cy + Math.sin(golden) * dist * 0.92 };
  });
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${leaves.length} packed circles`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {items.map((it, i) => (
          <g key={i}>
            <circle cx={it.x} cy={it.y} r={it.r} fill={PALETTE[i % PALETTE.length]} fillOpacity={0.34} stroke={PALETTE[i % PALETTE.length]} strokeOpacity={0.7} strokeWidth={1.4}>
              <title>{`${it.leaf.name}: ${(it.leaf.value ?? 1).toLocaleString()}`}</title>
            </circle>
            {it.r > 20 && <text x={it.x} y={it.y + 4} textAnchor="middle" fontSize={10.5} fill="var(--foreground)">{it.leaf.name}</text>}
          </g>
        ))}
      </svg>
    </Frame>
  );
}

interface TreePoint { node: HierarchyNode; x: number; y: number; depth: number }

function layoutTree(data: HierarchyNode, vertical: boolean): { pts: TreePoint[]; links: Array<{ x1: number; y1: number; x2: number; y2: number }> } {
  const pts: TreePoint[] = [];
  const links: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  const leafCount = Math.max(1, hierarchyLeaves(data).length);
  let leafCursor = 0;
  const depthMaxNode = (n: HierarchyNode): number => (n.children?.length ? 1 + Math.max(...n.children.map(depthMaxNode)) : 0);
  const maxDepth = Math.max(1, depthMaxNode(data));
  const widthSpan = W - PAD.l - PAD.r - 30;
  const heightSpan = H - PAD.t - PAD.b - 16;
  const place = (n: HierarchyNode, depth: number, parent?: TreePoint) => {
    const leaves = hierarchyLeaves(n).length;
    const leafMid = leafCursor + leaves / 2;
    let x: number;
    let y: number;
    if (vertical) {
      x = PAD.l + (leafMid / leafCount) * widthSpan;
      y = PAD.t + 12 + (depth / maxDepth) * (heightSpan - 12);
    } else {
      x = PAD.l + 16 + (depth / maxDepth) * widthSpan;
      y = PAD.t + ((leafMid / leafCount) * heightSpan);
    }
    const p: TreePoint = { node: n, x, y, depth };
    pts.push(p);
    if (parent) links.push({ x1: parent.x, y1: parent.y, x2: x, y2: y });
    if (n.children?.length) n.children.forEach((c) => place(c, depth + 1, p));
    else leafCursor += 1;
  };
  place(data, 0);
  return { pts, links };
}

/** Tree diagram (horizontal): root at left, leaves at right, bezier links. */
export function TreeDiagramChart({ data, title = "Tree diagram", className }: { data: HierarchyNode; title?: string; className?: string }) {
  const { pts, links } = layoutTree(data, false);
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${pts.length} nodes`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {links.map((l, i) => {
          const mx = (l.x1 + l.x2) / 2;
          return <path key={i} d={`M${l.x1},${l.y1} C${mx},${l.y1} ${mx},${l.y2} ${l.x2},${l.y2}`} fill="none" stroke="var(--border)" strokeWidth={1.6} />;
        })}
        {pts.map((p, i) => (
          <g key={i}>
            <circle cx={p.x} cy={p.y} r={p.node.children?.length ? 7 : 5} fill={PALETTE[p.depth % PALETTE.length]} stroke="var(--background)" strokeWidth={1.4}>
              <title>{p.node.name}</title>
            </circle>
            <text x={p.x + 11} y={p.y + 4} fontSize={11.5} fill="var(--foreground)">{p.node.name}</text>
          </g>
        ))}
      </svg>
    </Frame>
  );
}

/** Org chart: vertical tree (root at top). */
export function OrgChartChart({ data, title = "Org chart", className }: { data: HierarchyNode; title?: string; className?: string }) {
  const { pts, links } = layoutTree(data, true);
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${pts.length} nodes`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {links.map((l, i) => {
          const my = (l.y1 + l.y2) / 2;
          return <path key={i} d={`M${l.x1},${l.y1} C${l.x1},${my} ${l.x2},${my} ${l.x2},${l.y2}`} fill="none" stroke="var(--border)" strokeWidth={1.6} />;
        })}
        {pts.map((p, i) => (
          <g key={i}>
            <circle cx={p.x} cy={p.y} r={p.node.children?.length ? 7 : 5} fill={PALETTE[p.depth % PALETTE.length]} stroke="var(--background)" strokeWidth={1.4}>
              <title>{p.node.name}</title>
            </circle>
            <text x={p.x} y={p.y + 20} textAnchor="middle" fontSize={11.5} fill="var(--foreground)">{p.node.name}</text>
          </g>
        ))}
      </svg>
    </Frame>
  );
}

/** Dendrogram: horizontal tree naming parity. */
export function DendrogramChart({ data, title = "Dendrogram", className }: { data: HierarchyNode; title?: string; className?: string }) {
  return <TreeDiagramChart data={data} title={title} className={className} />;
}

/* ————————————————————————— relationship family —————————————————————————— */

export interface FlowData {
  nodes: string[];
  links: Array<{ source: string; target: string; value: number }>;
}

/** Alluvial (Sankey-style flows) with bezier ribbons. */
export function AlluvialChart({ data, title = "Alluvial diagram", className }: { data: FlowData; title?: string; className?: string }) {
  const incoming = new Map<string, string[]>();
  for (const l of data.links) {
    if (!incoming.has(l.target)) incoming.set(l.target, []);
    incoming.get(l.target)!.push(l.source);
  }
  const depth = new Map<string, number>();
  const computeDepth = (n: string, seen: Set<string>): number => {
    if (depth.has(n)) return depth.get(n)!;
    if (seen.has(n)) return 0;
    seen.add(n);
    const preds = incoming.get(n) ?? [];
    const d = preds.length ? Math.max(...preds.map((p) => computeDepth(p, seen))) + 1 : 0;
    depth.set(n, d);
    return d;
  };
  data.nodes.forEach((n) => computeDepth(n, new Set()));
  const maxDepth = Math.max(0, ...depth.values());
  const stages: string[][] = [];
  for (let d = 0; d <= maxDepth; d++) stages[d] = data.nodes.filter((n) => depth.get(n) === d);

  const outTotal = (n: string) => data.links.filter((l) => l.source === n).reduce((a, l) => a + l.value, 0);
  const inTotal = (n: string) => data.links.filter((l) => l.target === n).reduce((a, l) => a + l.value, 0);
  const through = (n: string) => Math.max(outTotal(n), inTotal(n), 1);
  const globalMax = Math.max(1, ...data.nodes.map(through));
  const innerH = H - PAD.t - PAD.b;
  const scale = (innerH * 0.82) / globalMax;
  const nodeW = 84;

  const positions = new Map<string, { x: number; y: number; h: number }>();
  stages.forEach((st, si) => {
    const x = PAD.l + (maxDepth === 0 ? 0 : (si / maxDepth) * (W - PAD.l - PAD.r - nodeW));
    const heights = st.map((n) => Math.max(10, through(n) * scale));
    const totalH = heights.reduce((a, b) => a + b, 0);
    const gapUnit = st.length > 1 ? Math.max(6, (innerH - totalH) / (st.length - 1)) : 0;
    let yCursor = PAD.t + Math.max(0, (innerH - totalH - gapUnit * (st.length - 1)) / 2);
    st.forEach((n, ni) => {
      positions.set(n, { x, y: yCursor, h: heights[ni]! });
      yCursor += heights[ni]! + gapUnit;
    });
  });

  const srcUsed = new Map<string, number>();
  const tgtUsed = new Map<string, number>();
  const ribbons = data.links.flatMap((l) => {
    const s = positions.get(l.source);
    const t = positions.get(l.target);
    if (!s || !t) return [];
    const sOff0 = srcUsed.get(l.source) ?? (s.y - s.y);
    const tOff0 = tgtUsed.get(l.target) ?? 0;
    const thick = l.value * scale;
    // center segments within node blocks
    const sStartPad = (s.h - through(l.source) * scale) / 2;
    const tStartPad = (t.h - through(l.target) * scale) / 2;
    const y0 = s.y + Math.max(0, sStartPad) + sOff0 * scale;
    const y1 = y0 + thick;
    const ty0 = t.y + Math.max(0, tStartPad) + tOff0 * scale;
    const ty1 = ty0 + thick;
    srcUsed.set(l.source, sOff0 + l.value);
    tgtUsed.set(l.target, tOff0 + l.value);
    const x0 = s.x + nodeW;
    const x1 = t.x;
    const mx = (x0 + x1) / 2;
    return [{ d: `M${x0},${y0.toFixed(1)} C${mx},${y0.toFixed(1)} ${mx},${ty0.toFixed(1)} ${x1},${ty0.toFixed(1)} L${x1},${ty1.toFixed(1)} C${mx},${ty1.toFixed(1)} ${mx},${y1.toFixed(1)} ${x0},${y1.toFixed(1)} Z`, label: `${l.source} → ${l.target}: ${l.value}` }];
  });

  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${data.links.length} flows across ${maxDepth + 1} stages`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {ribbons.map((r, i) => (
          <path key={i} d={r.d} fill={PALETTE[1]} fillOpacity={0.28} stroke="none">
            <title>{r.label}</title>
          </path>
        ))}
        {[...positions.entries()].map(([name, p]) => (
          <g key={name}>
            <rect x={p.x} y={p.y} width={nodeW} height={p.h} rx={4} fill={PALETTE[0]} fillOpacity={0.85} stroke="var(--background)" strokeWidth={1}>
              <title>{name}</title>
            </rect>
            <text x={p.x + nodeW / 2} y={p.y + p.h / 2 + 4} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--primary-foreground)">{name}</text>
          </g>
        ))}
      </svg>
    </Frame>
  );
}

export interface ChordNode {
  name: string;
  color?: string;
}

/** Chord diagram: outer arcs are entities, ribbons are flows. */
export function ChordChart({
  nodes,
  matrix,
  title = "Chord diagram",
  className,
}: {
  nodes: ChordNode[];
  matrix: number[][];
  title?: string;
  className?: string;
}) {
  const cx = W / 2;
  const cy = H / 2 + 4;
  const R = 118;
  const inner = R - 14;
  const totals = matrix.map((row) => row.reduce((a, b) => a + b, 0));
  const sum = totals.reduce((a, b) => a + b, 0) || 1;
  const angles = nodes.map((_, i) => {
    const span = (totals[i]! / sum) * Math.PI * 2;
    return span;
  });
  const starts: number[] = [];
  {
    let acc = -Math.PI / 2;
    for (const span of angles) { starts.push(acc); acc += span; }
  }
  const point = (r: number, a: number) => ({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  const arcPath = (r: number, a0: number, a1: number) => {
    const p0 = point(r, a0);
    const p1 = point(r, a1);
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return `M${p0.x.toFixed(1)},${p0.y.toFixed(1)} A${r},${r} 0 ${large} 1 ${p1.x.toFixed(1)},${p1.y.toFixed(1)}`;
  };
  const offsets = new Map<number, number>();
  const ribbons: Array<{ d: string; i: number; label: string }> = [];
  nodes.forEach((_, i) => {
    nodes.forEach((__, j) => {
      if (i >= j) return;
      const vij = matrix[i]?.[j] ?? 0;
      const vji = matrix[j]?.[i] ?? 0;
      const combined = vij + vji;
      if (combined === 0) return;
      const span = (combined / sum) * Math.PI * 2;
      const offI = offsets.get(i) ?? 0;
      const offJ = offsets.get(j) ?? 0;
      offsets.set(i, offI + span);
      offsets.set(j, offJ + span);
      const a0 = starts[i]! + offI;
      const a1 = a0 + span;
      const b0 = starts[j]! + offJ;
      const b1 = b0 + span;
      const pA0 = point(inner, a0);
      const pA1 = point(inner, a1);
      const pB0 = point(inner, b0);
      const pB1 = point(inner, b1);
      ribbons.push({
        d: `M${pA0.x.toFixed(1)},${pA0.y.toFixed(1)} Q${cx},${cy} ${pB0.x.toFixed(1)},${pB0.y.toFixed(1)} L${pB1.x.toFixed(1)},${pB1.y.toFixed(1)} Q${cx},${cy} ${pA1.x.toFixed(1)},${pA1.y.toFixed(1)} Z`,
        i,
        label: `${nodes[i]!.name} ↔ ${nodes[j]!.name}: ${combined}`,
      });
    });
  });
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${nodes.length} entities`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {ribbons.map((r, ri) => (
          <path key={ri} d={r.d} fill={PALETTE[r.i % PALETTE.length]} fillOpacity={0.45} stroke="var(--background)" strokeWidth={0.8}>
            <title>{r.label}</title>
          </path>
        ))}
        {nodes.map((n, i) => {
          const a0 = starts[i]!;
          const a1 = a0 + angles[i]!;
          const mid = (a0 + a1) / 2;
          const p = point(R + 18, mid);
          return (
            <g key={n.name}>
              <path d={arcPath(R, a0, a1)} fill="none" stroke={n.color ?? PALETTE[i % PALETTE.length]} strokeWidth={13}>
                <title>{`${n.name}: ${totals[i]}`}</title>
              </path>
              <text x={p.x} y={p.y} textAnchor="middle" fontSize={11.5} fontWeight={600} fill="var(--foreground)">{n.name}</text>
            </g>
          );
        })}
      </svg>
    </Frame>
  );
}

/** Wheel chart: donut slices with spokes — proportions around a hub. */
export function WheelChart({ data, title = "Wheel chart", centerLabel, className }: { data: SliceDatum[]; title?: string; centerLabel?: string; className?: string }) {
  const total = data.reduce((s, d) => s + d.value, 0) || 1;
  const cx = W / 2;
  const cy = H / 2 + 4;
  const R = 122;
  const inner = 26;
  const point = (r: number, a: number) => ({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  let acc = -Math.PI / 2;
  const slices = data.map((d, i) => {
    const span = (d.value / total) * Math.PI * 2;
    const a0 = acc;
    const a1 = acc + span;
    acc = a1;
    const p0 = point(inner, a0);
    const p1 = point(R, a0);
    const p2 = point(R, a1);
    const p3 = point(inner, a1);
    const large = span > Math.PI ? 1 : 0;
    return {
      d: `M${p0.x.toFixed(1)},${p0.y.toFixed(1)} L${p1.x.toFixed(1)},${p1.y.toFixed(1)} A${R},${R} 0 ${large} 1 ${p2.x.toFixed(1)},${p2.y.toFixed(1)} L${p3.x.toFixed(1)},${p3.y.toFixed(1)} A${inner},${inner} 0 ${1 - large} 0 ${p0.x.toFixed(1)},${p0.y.toFixed(1)} Z`,
      color: d.color ?? PALETTE[i % PALETTE.length],
      label: `${d.name}: ${d.value} (${Math.round((d.value / total) * 100)}%)`,
      mid: (a0 + a1) / 2,
    };
  });
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${data.length} slices`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {slices.map((s, i) => (
          <g key={i}>
            <path d={s.d} fill={s.color} fillOpacity={0.85} stroke="var(--background)" strokeWidth={1.4}>
              <title>{s.label}</title>
            </path>
            <line x1={cx} y1={cy} x2={cx + R * Math.cos(s.mid)} y2={cy + R * Math.sin(s.mid)} stroke="var(--background)" strokeWidth={1.6} opacity={0.65} />
          </g>
        ))}
        <circle cx={cx} cy={cy} r={inner - 6} fill="var(--card)" stroke="var(--border)" strokeWidth={1.4} />
        {centerLabel && <text x={cx} y={cy + 4} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--foreground)">{centerLabel}</text>}
      </svg>
    </Frame>
  );
}

/** Network graph: deterministic force layout (repulsion + springs). */
export function NetworkGraphChart({
  nodes,
  links,
  title = "Network graph",
  className,
}: {
  nodes: Array<{ id: string; label?: string; group?: number; value?: number }>;
  links: Array<{ source: string; target: string; value?: number }>;
  title?: string;
  className?: string;
}) {
  const positioned = React.useMemo(() => {
    const cx = W / 2;
    const cy = H / 2;
    const pts = nodes.map((n, i) => {
      const a = (i / Math.max(1, nodes.length)) * Math.PI * 2;
      const rad = 30 + (i % 5) * 34;
      return { id: n.id, label: n.label ?? n.id, group: n.group ?? 0, value: n.value ?? 1, x: cx + Math.cos(a) * rad * 1.5, y: cy + Math.sin(a) * rad };
    });
    const byId = new Map(pts.map((p) => [p.id, p]));
    for (let iter = 0; iter < 90; iter++) {
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const a = pts[i]!;
          const b = pts[j]!;
          let dx = a.x - b.x;
          let dy = a.y - b.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 0.01) { dx = 0.1; dy = 0.1; d2 = 0.02; }
          const f = Math.min(6, 2600 / d2) * 0.12;
          const d = Math.sqrt(d2);
          const ux = (dx / d) * f;
          const uy = (dy / d) * f;
          a.x += ux; a.y += uy;
          b.x -= ux; b.y -= uy;
        }
      }
      for (const l of links) {
        const a = byId.get(l.source);
        const b = byId.get(l.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.max(1, Math.hypot(dx, dy));
        const target = 110;
        const f = ((d - target) / d) * 0.08 * (l.value ?? 1);
        a.x += dx * f; a.y += dy * f;
        b.x -= dx * f; b.y -= dy * f;
      }
      for (const p of pts) {
        p.x += (cx - p.x) * 0.02;
        p.y += (cy - p.y) * 0.02;
        p.x = Math.min(W - 30, Math.max(30, p.x));
        p.y = Math.min(H - 24, Math.max(20, p.y));
      }
    }
    return { pts, byId };
  }, [nodes, links]);

  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${nodes.length} nodes, ${links.length} links`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {links.map((l, i) => {
          const a = positioned.byId.get(l.source);
          const b = positioned.byId.get(l.target);
          if (!a || !b) return null;
          return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={PALETTE[1]} strokeOpacity={0.4} strokeWidth={1 + Math.min(3, l.value ?? 1)} />;
        })}
        {positioned.pts.map((p) => (
          <g key={p.id}>
            <circle cx={p.x} cy={p.y} r={6 + Math.min(10, p.value * 1.6)} fill={PALETTE[p.group % PALETTE.length]} fillOpacity={0.9} stroke="var(--background)" strokeWidth={1.4}>
              <title>{p.label}</title>
            </circle>
            <text x={p.x} y={p.y - 12 - Math.min(10, p.value * 1.6)} textAnchor="middle" fontSize={11} fontWeight={500} fill="var(--foreground)">{p.label}</text>
          </g>
        ))}
      </svg>
    </Frame>
  );
}

/* ————————————————————————— financial family ————————————————————————————— */

export interface OhlcDatum {
  x: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export function CandlestickChart({ data, title = "Candlestick", className }: { data: OhlcDatum[]; title?: string; className?: string }) {
  const { y } = useScales(data.flatMap((d) => [d.high, d.low]), data.length);
  const slot = (W - PAD.l - PAD.r) / Math.max(1, data.length);
  const bw = Math.max(3, slot * 0.6);
  return (
    <SvgFrame title={title} className={className} labels={data.map((d) => d.x)} describe={`${title}: ${data.length} candles`}>
      {data.map((d, i) => {
        const cx = PAD.l + slot * i + slot / 2;
        const up = d.close >= d.open;
        const col = up ? PALETTE[2] : PALETTE[3];
        const top = y(Math.max(d.open, d.close));
        const bot = y(Math.min(d.open, d.close));
        return (
          <g key={d.x + i}>
            <line x1={cx} y1={y(d.high)} x2={cx} y2={y(d.low)} stroke={col} strokeWidth={1.4} />
            <rect x={cx - bw / 2} y={top} width={bw} height={Math.max(1.5, bot - top)} rx={1.5} fill={col} fillOpacity={up ? 0.25 : 0.9} stroke={col} strokeWidth={1.2}>
              <title>{`${d.x}: O ${d.open} H ${d.high} L ${d.low} C ${d.close}`}</title>
            </rect>
          </g>
        );
      })}
    </SvgFrame>
  );
}

export function OHLCChart({ data, title = "OHLC bars", className }: { data: OhlcDatum[]; title?: string; className?: string }) {
  const { y } = useScales(data.flatMap((d) => [d.high, d.low]), data.length);
  const slot = (W - PAD.l - PAD.r) / Math.max(1, data.length);
  return (
    <SvgFrame title={title} className={className} labels={data.map((d) => d.x)} describe={`${title}: ${data.length} bars`}>
      {data.map((d, i) => {
        const cx = PAD.l + slot * i + slot / 2;
        const up = d.close >= d.open;
        const col = up ? PALETTE[2] : PALETTE[3];
        const arm = Math.max(5, slot * 0.28);
        return (
          <g key={d.x + i} stroke={col} strokeWidth={1.8}>
            <line x1={cx} y1={y(d.high)} x2={cx} y2={y(d.low)} />
            <line x1={cx - arm} y1={y(d.open)} x2={cx} y2={y(d.open)} />
            <line x1={cx} y1={y(d.close)} x2={cx + arm} y2={y(d.close)} />
            <title>{`${d.x}: O ${d.open} H ${d.high} L ${d.low} C ${d.close}`}</title>
          </g>
        );
      })}
    </SvgFrame>
  );
}

/** Volume profile: horizontal histogram of volume by price level. */
export function VolumeProfileChart({ data, title = "Volume profile", className }: { data: OhlcDatum[]; title?: string; className?: string }) {
  const prices = data.flatMap((d) => [d.high, d.low]);
  const minP = Math.min(...prices, 0);
  const maxP = Math.max(...prices, minP + 1);
  const levels = 14;
  const buckets = Array.from({ length: levels }, (_, i) => ({ vol: 0, price: minP + ((i + 0.5) / levels) * (maxP - minP) }));
  data.forEach((d) => {
    const mid = (d.high + d.low) / 2;
    const idx = Math.min(levels - 1, Math.max(0, Math.floor(((mid - minP) / (maxP - minP)) * levels)));
    buckets[idx]!.vol += d.volume ?? (d.high - d.low) * 10 + 5;
  });
  const maxVol = Math.max(...buckets.map((b) => b.vol), 1);
  const rowH = (H - PAD.t - PAD.b) / levels;
  return (
    <SvgFrame title={title} className={className} describe={`${title}: volume by ${levels} price levels`}>
      {buckets.map((b, i) => {
        const yTop = H - PAD.b - (i + 1) * rowH;
        return (
          <g key={i}>
            <rect x={PAD.l} y={yTop + 2} width={((W - PAD.l - PAD.r - 70) * b.vol) / maxVol} height={Math.max(2, rowH - 4)} rx={3} fill={PALETTE[1]} fillOpacity={0.75}>
              <title>{`~${b.price.toFixed(1)}: ${Math.round(b.vol)}`}</title>
            </rect>
            <text x={W - PAD.r - 64} y={yTop + rowH / 2 + 4} fontSize={11} fill="var(--muted-foreground)">{b.price.toFixed(1)}</text>
          </g>
        );
      })}
    </SvgFrame>
  );
}

/* ————————————————————————— engineering family ——————————————————————————— */

export interface GanttTask {
  id: string;
  label: string;
  start: number;
  end: number;
  progress?: number;
  color?: string;
  deps?: string[];
}

/** Gantt: tasks over a time axis with progress fill and dependency arrows. */
export function GanttChart({ tasks, title = "Gantt chart", className }: { tasks: GanttTask[]; title?: string; className?: string }) {
  const min = Math.min(...tasks.map((t) => t.start), 0);
  const max = Math.max(...tasks.map((t) => t.end), min + 1);
  const labelW = 150;
  const innerW = W - labelW - PAD.r;
  const xAt = (v: number) => labelW + ((v - min) / (max - min)) * innerW;
  const rowH = Math.min(34, (H - PAD.t - PAD.b) / Math.max(1, tasks.length));
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const ticks = 6;
  const arrowId = React.useId().replace(/[:]/g, "");
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${tasks.length} tasks`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        <defs>
          <marker id={arrowId} viewBox="0 0 10 10" refX={8} refY={5} markerWidth={6} markerHeight={6} orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="var(--muted-foreground)" />
          </marker>
        </defs>
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const v = min + ((max - min) * i) / ticks;
          return (
            <g key={i}>
              <line x1={xAt(v)} y1={PAD.t} x2={xAt(v)} y2={H - PAD.b} stroke="var(--border)" strokeDasharray="3 4" />
              <text x={xAt(v)} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--muted-foreground)">{Math.round(v)}</text>
            </g>
          );
        })}
        {tasks.flatMap((t) =>
          (t.deps ?? []).map((depId) => {
            const dep = byId.get(depId);
            if (!dep) return null;
            const y1 = PAD.t + tasks.indexOf(dep) * rowH + rowH / 2;
            const y2 = PAD.t + tasks.indexOf(t) * rowH + rowH / 2;
            const x1 = xAt(dep.end);
            const x2 = xAt(t.start);
            const mx = (x1 + x2) / 2 + 6;
            return <path key={`${depId}-${t.id}`} d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2 - 4},${y2}`} fill="none" stroke="var(--muted-foreground)" strokeWidth={1.3} opacity={0.7} markerEnd={`url(#${arrowId})`} />;
          }),
        )}
        {tasks.map((t, i) => {
          const y = PAD.t + i * rowH + 4;
          const h = Math.max(10, rowH - 10);
          const col = t.color ?? PALETTE[i % PALETTE.length];
          const prog = Math.min(1, Math.max(0, t.progress ?? 0));
          return (
            <g key={t.id}>
              <text x={labelW - 10} y={y + h / 2 + 4} textAnchor="end" fontSize={12} fill="var(--foreground)">{t.label}</text>
              <rect x={xAt(t.start)} y={y} width={Math.max(3, xAt(t.end) - xAt(t.start))} height={h} rx={5} fill={col} fillOpacity={0.22} stroke={col} strokeWidth={1.4}>
                <title>{`${t.label}: ${t.start} → ${t.end}${t.progress !== undefined ? ` · ${Math.round(t.progress * 100)}%` : ""}`}</title>
              </rect>
              {prog > 0 && <rect x={xAt(t.start)} y={y} width={Math.max(3, (xAt(t.end) - xAt(t.start)) * prog)} height={h} rx={5} fill={col} fillOpacity={0.85} pointerEvents="none" />}
            </g>
          );
        })}
      </svg>
    </Frame>
  );
}

/** X-range / floating bars: spans on a category axis. */
export function RangeBarChart({
  rows,
  title = "Range bars (x-range)",
  className,
}: {
  rows: Array<{ label: string; start: number; end: number; color?: string }>;
  title?: string;
  className?: string;
}) {
  const vals = rows.flatMap((r) => [r.start, r.end]);
  const min = Math.min(...vals, 0);
  const max = Math.max(...vals, min + 1);
  const labelW = 130;
  const innerW = W - labelW - PAD.r;
  const xAt = (v: number) => labelW + ((v - min) / (max - min)) * innerW;
  const rowH = (H - PAD.t - PAD.b) / Math.max(1, rows.length);
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${rows.length} ranges`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {rows.map((r, i) => {
          const y = PAD.t + i * rowH + rowH / 2;
          const col = r.color ?? PALETTE[i % PALETTE.length];
          return (
            <g key={r.label}>
              <text x={labelW - 10} y={y + 4} textAnchor="end" fontSize={12} fill="var(--foreground)">{r.label}</text>
              <rect x={xAt(r.start)} y={y - 8} width={Math.max(3, xAt(r.end) - xAt(r.start))} height={16} rx={8} fill={col} fillOpacity={0.78}>
                <title>{`${r.label}: ${r.start} → ${r.end}`}</title>
              </rect>
              <text x={xAt(r.start) - 6} y={y + 4} textAnchor="end" fontSize={11} fill="var(--muted-foreground)">{r.start}</text>
              <text x={xAt(r.end) + 6} y={y + 4} fontSize={11} fill="var(--muted-foreground)">{r.end}</text>
            </g>
          );
        })}
      </svg>
    </Frame>
  );
}

/** Waterfall: sequential deltas from a running total. */
export function WaterfallChart({
  steps,
  title = "Waterfall",
  className,
  format,
}: {
  steps: Array<{ label: string; value: number; total?: boolean }>;
  title?: string;
  className?: string;
  format?: (v: number) => string;
}) {
  const fmt = format ?? ((v: number) => v.toLocaleString());
  let running = 0;
  const computed = steps.map((s) => {
    if (s.total) return { ...s, from: 0, to: running, kind: "total" as const };
    const from = running;
    running += s.value;
    return { ...s, from, to: running, kind: (s.value >= 0 ? "up" : "down") as "up" | "down" };
  });
  const vals = computed.flatMap((c) => [c.from, c.to]);
  const { y } = useScales(vals.length ? vals : [0, 1], steps.length);
  const slot = (W - PAD.l - PAD.r) / Math.max(1, steps.length);
  const bw = Math.max(8, slot * 0.62);
  return (
    <SvgFrame title={title} className={className} labels={steps.map((s) => s.label)} describe={`${title}: ${steps.length} steps`}>
      {computed.map((c, i) => {
        const cx = PAD.l + slot * i + slot / 2;
        const top = y(Math.max(c.from, c.to));
        const bot = y(Math.min(c.from, c.to));
        const col = c.kind === "total" ? PALETTE[1] : c.kind === "up" ? PALETTE[2] : PALETTE[3];
        const next = computed[i + 1];
        return (
          <g key={c.label}>
            <rect x={cx - bw / 2} y={top} width={bw} height={Math.max(2, bot - top)} rx={4} fill={col} fillOpacity={0.85}>
              <title>{`${c.label}: ${c.total ? fmt(c.to) : (c.value >= 0 ? "+" : "") + fmt(c.value)}`}</title>
            </rect>
            {next && <line x1={cx + bw / 2} y1={y(c.to)} x2={PAD.l + slot * (i + 1) + slot / 2 - bw / 2} y2={y(c.to)} stroke="var(--muted-foreground)" strokeDasharray="3 3" opacity={0.6} />}
            <text x={cx} y={top - 6} textAnchor="middle" fontSize={11} fill="var(--foreground)">{c.total ? fmt(c.to) : fmt(c.value)}</text>
          </g>
        );
      })}
    </SvgFrame>
  );
}

/** Control chart: run chart with mean and ±kσ limits. */
export function ControlChart({
  data,
  title = "Control chart",
  className,
  k = 3,
}: {
  data: ChartDatum[];
  title?: string;
  className?: string;
  k?: number;
}) {
  const values = data.map((d) => Number(d.y ?? d.value ?? 0));
  const mean = values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, values.length));
  const { x, y } = useScales(values, data.length);
  const out = values.some((v) => Math.abs(v - mean) > k * sd);
  return (
    <SvgFrame title={title} className={className} labels={data.map((d) => String(d.x ?? ""))} describe={`${title}: mean ${mean.toFixed(2)}, ±${k}σ limits${out ? ", out of control points present" : ""}`}>
      <line x1={PAD.l} y1={y(mean + k * sd)} x2={W - PAD.r} y2={y(mean + k * sd)} stroke={PALETTE[3]} strokeDasharray="5 4" strokeWidth={1.4} />
      <line x1={PAD.l} y1={y(mean - k * sd)} x2={W - PAD.r} y2={y(mean - k * sd)} stroke={PALETTE[3]} strokeDasharray="5 4" strokeWidth={1.4} />
      <line x1={PAD.l} y1={y(mean)} x2={W - PAD.r} y2={y(mean)} stroke={PALETTE[2]} strokeDasharray="2 3" strokeWidth={1.4} />
      <text x={W - PAD.r - 4} y={y(mean + k * sd) - 5} textAnchor="end" fontSize={11} fill={PALETTE[3]}>UCL</text>
      <text x={W - PAD.r - 4} y={y(mean) - 5} textAnchor="end" fontSize={11} fill={PALETTE[2]}>mean</text>
      <text x={W - PAD.r - 4} y={y(mean - k * sd) + 14} textAnchor="end" fontSize={11} fill={PALETTE[3]}>LCL</text>
      <polyline points={values.map((v, i) => `${x(i)},${y(v).toFixed(1)}`).join(" ")} fill="none" stroke={PALETTE[1]} strokeWidth={2} />
      {values.map((v, i) => (
        <circle key={i} cx={x(i)} cy={y(v)} r={Math.abs(v - mean) > k * sd ? 4.6 : 3} fill={Math.abs(v - mean) > k * sd ? PALETTE[3] : PALETTE[1]} stroke="var(--background)" strokeWidth={1}>
          <title>{`point ${i + 1}: ${v}`}</title>
        </circle>
      ))}
    </SvgFrame>
  );
}

/** Bullet chart: actual bar vs target marker on qualitative bands. */
export function BulletChart({
  rows,
  title = "Bullet chart",
  className,
}: {
  rows: Array<{ label: string; value: number; target: number; ranges: [number, number, number] }>;
  title?: string;
  className?: string;
}) {
  const max = Math.max(1, ...rows.flatMap((r) => [...r.ranges, r.value, r.target]));
  const labelW = 130;
  const innerW = W - labelW - PAD.r - 10;
  const xAt = (v: number) => labelW + (v / max) * innerW;
  const rowH = (H - PAD.t - PAD.b) / Math.max(1, rows.length);
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${rows.length} bullets`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {rows.map((r, i) => {
          const y = PAD.t + i * rowH + rowH / 2;
          const opacities = [0.16, 0.3, 0.46];
          return (
            <g key={r.label}>
              <text x={labelW - 10} y={y + 4} textAnchor="end" fontSize={12} fill="var(--foreground)">{r.label}</text>
              {r.ranges.map((rangeEnd, ri) => {
                const x0 = ri === 0 ? xAt(0) : xAt(r.ranges[ri - 1]!);
                return <rect key={ri} x={x0} y={y - 11} width={Math.max(1, xAt(rangeEnd) - x0)} height={22} fill={PALETTE[0]} fillOpacity={opacities[ri]} stroke="var(--background)" strokeWidth={0.8} />;
              })}
              <rect x={xAt(0)} y={y - 4} width={Math.max(2, xAt(r.value) - xAt(0))} height={8} rx={3} fill={PALETTE[1]}>
                <title>{`${r.label}: ${r.value} (target ${r.target})`}</title>
              </rect>
              <line x1={xAt(r.target)} y1={y - 13} x2={xAt(r.target)} y2={y + 13} stroke="var(--foreground)" strokeWidth={3} strokeLinecap="round" />
            </g>
          );
        })}
      </svg>
    </Frame>
  );
}

/** Funnel: centered trapezoids shrinking stage to stage. */
export function FunnelChart({ stages, title = "Funnel chart", className }: { stages: Array<{ label: string; value: number; color?: string }>; title?: string; className?: string }) {
  const max = Math.max(1, ...stages.map((s) => s.value));
  const rowH = (H - PAD.t - PAD.b) / Math.max(1, stages.length);
  const cx = W / 2;
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${stages.length} stages from ${stages[0]?.value ?? 0} to ${stages[stages.length - 1]?.value ?? 0}`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {stages.map((s, i) => {
          const wTop = (s.value / max) * (W - 220);
          const next = stages[i + 1];
          const wBot = next ? (next.value / max) * (W - 220) : wTop * 0.86;
          const y0 = PAD.t + i * rowH + 2;
          const y1 = PAD.t + (i + 1) * rowH - 2;
          const conv = i > 0 && stages[i - 1]!.value > 0 ? Math.round((s.value / stages[i - 1]!.value) * 100) : 100;
          return (
            <g key={s.label}>
              <polygon points={`${cx - wTop / 2},${y0} ${cx + wTop / 2},${y0} ${cx + wBot / 2},${y1} ${cx - wBot / 2},${y1}`} fill={s.color ?? PALETTE[i % PALETTE.length]} fillOpacity={0.8} stroke="var(--background)" strokeWidth={1.4}>
                <title>{`${s.label}: ${s.value.toLocaleString()} (${conv}% of previous)`}</title>
              </polygon>
              <text x={cx} y={(y0 + y1) / 2 + 4} textAnchor="middle" fontSize={12} fontWeight={600} fill="var(--primary-foreground)">{s.label} · {s.value.toLocaleString()}</text>
            </g>
          );
        })}
      </svg>
    </Frame>
  );
}

/** Pyramid: centered paired bars. */
export function PyramidChart({
  rows,
  title = "Pyramid chart",
  className,
}: {
  rows: Array<{ label: string; left: number; right?: number }>;
  title?: string;
  className?: string;
}) {
  const max = Math.max(1, ...rows.flatMap((r) => [r.left, r.right ?? 0]));
  const rowH = (H - PAD.t - PAD.b) / Math.max(1, rows.length);
  const cx = W / 2;
  const half = (W - 260) / 2;
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${rows.length} tiers`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {rows.map((r, i) => {
          const y = PAD.t + i * rowH + 3;
          const h = Math.max(4, rowH - 6);
          const lw = (r.left / max) * half;
          const rw = ((r.right ?? r.left) / max) * half;
          return (
            <g key={r.label}>
              <rect x={cx - lw} y={y} width={lw} height={h} rx={3} fill={PALETTE[1]} fillOpacity={0.82}>
                <title>{`${r.label} left: ${r.left}`}</title>
              </rect>
              <rect x={cx} y={y} width={rw} height={h} rx={3} fill={PALETTE[0]} fillOpacity={0.82}>
                <title>{`${r.label} right: ${r.right ?? r.left}`}</title>
              </rect>
              <text x={cx} y={y + h / 2 + 4} textAnchor="middle" fontSize={11.5} fontWeight={600} fill="var(--primary-foreground)">{r.label}</text>
            </g>
          );
        })}
      </svg>
    </Frame>
  );
}

/** Tornado: mirrored bars sorted by impact, largest at top. */
export function TornadoChart({ rows, title = "Tornado chart", className }: { rows: Array<{ label: string; low: number; high: number }>; title?: string; className?: string }) {
  const sorted = [...rows].sort((a, b) => Math.abs(b.high) + Math.abs(b.low) - (Math.abs(a.high) + Math.abs(a.low)));
  const max = Math.max(1, ...sorted.flatMap((r) => [Math.abs(r.high), Math.abs(r.low)]));
  const rowH = (H - PAD.t - PAD.b) / Math.max(1, sorted.length);
  const cx = W / 2;
  const half = (W - 300) / 2;
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${sorted.length} drivers`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        <line x1={cx} y1={PAD.t} x2={cx} y2={H - PAD.b} stroke="var(--border)" />
        {sorted.map((r, i) => {
          const y = PAD.t + i * rowH + 4;
          const h = Math.max(5, rowH - 9);
          const lw = (Math.abs(r.low) / max) * half;
          const rw = (Math.abs(r.high) / max) * half;
          return (
            <g key={r.label}>
              <rect x={cx - lw} y={y} width={lw} height={h} rx={3} fill={PALETTE[3]} fillOpacity={0.8}>
                <title>{`${r.label} downside: ${r.low}`}</title>
              </rect>
              <rect x={cx} y={y} width={rw} height={h} rx={3} fill={PALETTE[2]} fillOpacity={0.8}>
                <title>{`${r.label} upside: ${r.high}`}</title>
              </rect>
              <text x={cx} y={y + h / 2 + 4} textAnchor="middle" fontSize={11.5} fontWeight={600} fill="var(--primary-foreground)">{r.label}</text>
            </g>
          );
        })}
      </svg>
    </Frame>
  );
}

/** Population pyramid: mirrored age bands. */
export function PopulationPyramidChart({
  bands,
  title = "Population pyramid",
  className,
}: {
  bands: Array<{ label: string; left: number; right: number; leftLabel?: string; rightLabel?: string }>;
  title?: string;
  className?: string;
}) {
  const max = Math.max(1, ...bands.flatMap((b) => [b.left, b.right]));
  const rowH = (H - PAD.t - PAD.b) / Math.max(1, bands.length);
  const cx = W / 2;
  const half = (W - 220) / 2;
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${bands.length} bands`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        <line x1={cx} y1={PAD.t} x2={cx} y2={H - PAD.b} stroke="var(--border)" />
        {bands.map((b, i) => {
          const y = PAD.t + i * rowH + 3;
          const h = Math.max(4, rowH - 6);
          const lw = (b.left / max) * half;
          const rw = (b.right / max) * half;
          return (
            <g key={b.label}>
              <rect x={cx - lw} y={y} width={lw} height={h} fill={PALETTE[1]} fillOpacity={0.8}>
                <title>{`${b.leftLabel ?? b.label} ${b.label}: ${b.left.toLocaleString()}`}</title>
              </rect>
              <rect x={cx} y={y} width={rw} height={h} fill={PALETTE[0]} fillOpacity={0.8}>
                <title>{`${b.rightLabel ?? b.label} ${b.label}: ${b.right.toLocaleString()}`}</title>
              </rect>
              <text x={cx} y={y + h / 2 + 4} textAnchor="middle" fontSize={11} fill="var(--foreground)">{b.label}</text>
            </g>
          );
        })}
      </svg>
    </Frame>
  );
}

/** Polar area (Nightingale): equal angles, radius ∝ value. */
export function PolarAreaChart({ data, title = "Polar area", className }: { data: SliceDatum[]; title?: string; className?: string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const cx = W / 2;
  const cy = H / 2 + 4;
  const R = 118;
  const point = (r: number, a: number) => ({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  const seg = (Math.PI * 2) / Math.max(1, data.length);
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${data.length} sectors`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {data.map((d, i) => {
          const a0 = -Math.PI / 2 + i * seg + 0.02;
          const a1 = -Math.PI / 2 + (i + 1) * seg - 0.02;
          const r = Math.max(6, (d.value / max) * R);
          const p1 = point(r, a0);
          const p2 = point(r, a1);
          const large = a1 - a0 > Math.PI ? 1 : 0;
          return (
            <path key={d.name} d={`M${cx},${cy} L${p1.x.toFixed(1)},${p1.y.toFixed(1)} A${r},${r} 0 ${large} 1 ${p2.x.toFixed(1)},${p2.y.toFixed(1)} Z`} fill={d.color ?? PALETTE[i % PALETTE.length]} fillOpacity={0.8} stroke="var(--background)" strokeWidth={1.4}>
              <title>{`${d.name}: ${d.value}`}</title>
            </path>
          );
        })}
        {data.map((d, i) => {
          const mid = -Math.PI / 2 + (i + 0.5) * seg;
          const r = Math.max(6, (d.value / max) * R) + 14;
          const p = point(r, mid);
          return <text key={d.name} x={p.x} y={p.y} textAnchor="middle" fontSize={11.5} fontWeight={600} fill="var(--foreground)">{d.name}</text>;
        })}
      </svg>
    </Frame>
  );
}

/** Nightingale rose — same geometry, rose naming. */
export function NightingaleChart(props: Parameters<typeof PolarAreaChart>[0]) {
  return <PolarAreaChart {...props} title={props.title ?? "Nightingale rose"} />;
}

/* ————————————————————————— geospatial & small multiples ——————————————————— */

/** Dot map: points on an abstract canvas (feed projected lon/lat, 0..1). */
export function MapChart({
  points,
  title = "Map (dot plot)",
  className,
}: {
  points: Array<{ x: number; y: number; label?: string; value?: number }>;
  title?: string;
  className?: string;
}) {
  const maxV = Math.max(1, ...points.map((p) => p.value ?? 1));
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${points.length} locations`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {points.map((p, i) => {
          const x = PAD.l + Math.min(1, Math.max(0, p.x)) * (W - PAD.l - PAD.r);
          const y = PAD.t + Math.min(1, Math.max(0, p.y)) * (H - PAD.t - PAD.b);
          const r = 3 + ((p.value ?? 1) / maxV) * 9;
          return (
            <g key={i}>
              <circle cx={x} cy={y} r={r} fill={PALETTE[1]} fillOpacity={0.55} stroke={PALETTE[1]} strokeWidth={1}>
                <title>{p.label ?? `${p.x.toFixed(2)}, ${p.y.toFixed(2)}`}</title>
              </circle>
              {p.label && r > 6 && <text x={x} y={y - r - 5} textAnchor="middle" fontSize={10.5} fill="var(--foreground)">{p.label}</text>}
            </g>
          );
        })}
      </svg>
    </Frame>
  );
}

/** Geo circle map alias (sized dots = the choropleth-free default). */
export function GeoCircleMapChart(props: Parameters<typeof MapChart>[0]) {
  return <MapChart {...props} title={props.title ?? "Geo circles"} />;
}

/** Small multiples: a grid of mini line charts, shared scale. */
export function SmallMultiplesChart({
  panels,
  columns = 3,
  title = "Small multiples",
  className,
}: {
  panels: Array<{ label: string; values: number[]; color?: string }>;
  columns?: number;
  title?: string;
  className?: string;
}) {
  const all = panels.flatMap((p) => p.values);
  const min = Math.min(...all, 0);
  const max = Math.max(...all, min + 1);
  const span = max - min || 1;
  const cols = Math.max(1, columns);
  const rows = Math.ceil(panels.length / cols);
  const pw = (W - PAD.l - PAD.r) / cols;
  const ph = (H - PAD.t - PAD.b) / Math.max(1, rows);
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${panels.length} panels`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {panels.map((panel, i) => {
          const col = i % cols;
          const row = Math.floor(i / cols);
          const ox = PAD.l + col * pw;
          const oy = PAD.t + row * ph;
          const iw = pw - 16;
          const ih = ph - 30;
          const pts = panel.values.map((v, vi) => ({
            x: ox + 8 + (panel.values.length <= 1 ? iw / 2 : (vi / (panel.values.length - 1)) * iw),
            y: oy + 20 + (1 - (v - min) / span) * ih,
          }));
          const colr = panel.color ?? PALETTE[i % PALETTE.length];
          return (
            <g key={panel.label}>
              <rect x={ox + 2} y={oy + 2} width={pw - 4} height={ph - 4} rx={6} fill="none" stroke="var(--border)" />
              <text x={ox + 10} y={oy + 15} fontSize={11} fontWeight={600} fill="var(--foreground)">{panel.label}</text>
              <polyline points={pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")} fill="none" stroke={colr} strokeWidth={1.8}>
                <title>{`${panel.label}: ${panel.values.join(", ")}`}</title>
              </polyline>
            </g>
          );
        })}
      </svg>
    </Frame>
  );
}

/** Timeline chart: events on a horizontal time axis. */
export function TimelineChart({
  events,
  title = "Timeline",
  className,
}: {
  events: Array<{ label: string; at: number; color?: string; sub?: string }>;
  title?: string;
  className?: string;
}) {
  const min = Math.min(...events.map((e) => e.at), 0);
  const max = Math.max(...events.map((e) => e.at), min + 1);
  const xAt = (v: number) => PAD.l + ((v - min) / (max - min)) * (W - PAD.l - PAD.r);
  const midY = H / 2;
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${events.length} events`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        <line x1={PAD.l} y1={midY} x2={W - PAD.r} y2={midY} stroke="var(--border)" strokeWidth={2} />
        {events.map((e, i) => {
          const x = xAt(e.at);
          const above = i % 2 === 0;
          const col = e.color ?? PALETTE[i % PALETTE.length];
          const ty = above ? midY - 26 : midY + 40;
          return (
            <g key={e.label}>
              <line x1={x} y1={midY} x2={x} y2={above ? midY - 16 : midY + 16} stroke={col} strokeWidth={1.6} />
              <circle cx={x} cy={midY} r={6} fill={col} stroke="var(--background)" strokeWidth={1.6}>
                <title>{`${e.label}${e.sub ? ` — ${e.sub}` : ""}`}</title>
              </circle>
              <text x={x} y={ty} textAnchor="middle" fontSize={11.5} fontWeight={600} fill="var(--foreground)">{e.label}</text>
              {e.sub && <text x={x} y={ty + (above ? -13 : 26)} textAnchor="middle" fontSize={10.5} fill="var(--muted-foreground)">{e.sub}</text>}
            </g>
          );
        })}
      </svg>
    </Frame>
  );
}

/* ————————————————————————— sparklines ——————————————————————————————————— */

export function SparklineChart({
  data,
  color,
  width = 120,
  height = 32,
  strokeWidth = 1.8,
  className,
  title,
}: {
  data: number[];
  color?: string;
  width?: number;
  height?: number;
  strokeWidth?: number;
  className?: string;
  title?: string;
}) {
  if (data.length < 2) return <span className={cn("text-muted-foreground inline-block", className)} style={{ width, height }} aria-hidden />;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const pad = 2;
  const pts = data.map((v, i) => `${((i / (data.length - 1)) * (width - pad * 2) + pad).toFixed(1)},${(height - pad - ((v - min) / span) * (height - pad * 2)).toFixed(1)}`);
  const col = color ?? PALETTE[1];
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={cn("inline-block align-middle", className)} role="img" aria-label={title ?? `Sparkline: ${data.slice(0, 5).join(", ")}…`}>
      <polyline points={pts.join(" ")} fill="none" stroke={col} strokeWidth={strokeWidth} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function SparkbarChart({ data, color, width = 120, height = 32, className, title }: { data: number[]; color?: string; width?: number; height?: number; className?: string; title?: string }) {
  const max = Math.max(1, ...data);
  const bw = width / Math.max(1, data.length);
  const col = color ?? PALETTE[1];
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={cn("inline-block align-middle", className)} role="img" aria-label={title ?? `Spark bars: ${data.slice(0, 5).join(", ")}…`}>
      {data.map((v, i) => {
        const h = Math.max(2, (v / max) * (height - 2));
        return <rect key={i} x={i * bw + 0.6} y={height - h} width={Math.max(1.5, bw - 1.2)} height={h} rx={1.5} fill={col} fillOpacity={0.85} />;
      })}
    </svg>
  );
}

export function SparkareaChart({ data, color, width = 120, height = 32, className, title }: { data: number[]; color?: string; width?: number; height?: number; className?: string; title?: string }) {
  if (data.length < 2) return <span className={cn("inline-block", className)} style={{ width, height }} aria-hidden />;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const pad = 2;
  const pts = data.map((v, i) => ({ x: (i / (data.length - 1)) * (width - pad * 2) + pad, y: height - pad - ((v - min) / span) * (height - pad * 2) }));
  const col = color ?? PALETTE[1];
  const line = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={cn("inline-block align-middle", className)} role="img" aria-label={title ?? `Spark area: ${data.slice(0, 5).join(", ")}…`}>
      <path d={`${line} L${pts[pts.length - 1]!.x.toFixed(1)},${height} L${pts[0]!.x.toFixed(1)},${height} Z`} fill={col} fillOpacity={0.25} />
      <path d={line} fill="none" stroke={col} strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** Sankey naming parity (diagram wording). */
export const SankeyDiagramChart = SankeyChart;

/** Marimekko/mosaic: column width ∝ segment-group share, heights ∝ segment share. */
export function MarimekkoChart({
  rows,
  title = "Marimekko (mosaic)",
  className,
}: {
  rows: Array<{ label: string; segments: Array<{ label: string; value: number }> }>;
  title?: string;
  className?: string;
}) {
  const rowTotals = rows.map((r) => r.segments.reduce((a, s) => a + s.value, 0));
  const grand = rowTotals.reduce((a, b) => a + b, 0) || 1;
  const innerW = W - PAD.l - PAD.r;
  let xCursor = PAD.l;
  const cells: Array<{ d: string; x: number; y: number; w: number; h: number; color: string; label: string }> = [];
  rows.forEach((r, ri) => {
    const colW = (rowTotals[ri]! / grand) * innerW;
    const x0 = xCursor;
    xCursor += colW;
    let yCursor = PAD.t;
    const total = rowTotals[ri]! || 1;
    r.segments.forEach((s, si) => {
      const h = (s.value / total) * (H - PAD.t - PAD.b - 18);
      cells.push({ d: "", x: x0 + 1, y: yCursor, w: Math.max(1, colW - 2), h: Math.max(1, h - 1), color: PALETTE[si % PALETTE.length], label: `${r.label} · ${s.label}: ${s.value}` });
      yCursor += h;
    });
  });
  return (
    <Frame title={title} height={undefined} className={className} describe={`${title}: ${rows.length} columns`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="presentation">
        {cells.map((c, i) => (
          <rect key={i} x={c.x} y={c.y} width={c.w} height={c.h} fill={c.color} fillOpacity={0.8} stroke="var(--background)" strokeWidth={0.8}>
            <title>{c.label}</title>
          </rect>
        ))}
        {rows.map((r, ri) => {
          void ri;
          return null;
        })}
      </svg>
      <div className="text-muted-foreground flex flex-wrap gap-3 pt-1 text-[length:var(--t-11)]">
        {rows.map((r) => (
          <span key={r.label}>{r.label}</span>
        ))}
      </div>
    </Frame>
  );
}
