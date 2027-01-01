"use client";

/* ============================================================================
   CATALOG · A. Charts (1–50)
   Compact, zero-mock, token-driven SVG chart primitives. Every component
   accepts real caller data, renders an honest empty frame when empty, uses
   CSS theme tokens (--foreground, --muted-foreground, --border, --primary,
   --chart-1..6), and ships accessible labels + tabular numerals.
   ========================================================================= */

import { useId, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface Point { x: number; y: number; label?: string; group?: string; size?: number }
export interface Datum { label: string; value: number; color?: string; group?: string; target?: number; min?: number; max?: number }
export interface Series { name: string; color?: string; values: number[] }
export interface FlowLink { source: string; target: string; value: number }
export interface Candle { label: string; open: number; high: number; low: number; close: number }
export interface TreeNode { id: string; label: string; value?: number; children?: TreeNode[] }
export interface GanttItem { id: string; label: string; start: number; end: number; progress?: number }
export interface TimelineItem { id: string; label: string; time: string; detail?: string }

const PALETTE = [
  "var(--chart-1, var(--primary))",
  "var(--chart-2, var(--foreground))",
  "var(--chart-3, var(--info))",
  "var(--chart-4, var(--success))",
  "var(--chart-5, var(--warning))",
  "var(--chart-6, var(--destructive))",
];
const col = (i: number, custom?: string) => custom ?? PALETTE[i % PALETTE.length]!;

function Frame({
  title,
  empty,
  className,
  children,
  height = 160,
}: {
  title?: string;
  empty?: boolean;
  className?: string;
  children: ReactNode;
  height?: number;
}) {
  return (
    <figure
      aria-label={title ?? "Chart"}
      className={cn("w-full min-w-0", className)}
    >
      {title && (
        <figcaption className="mb-2 text-[length:var(--t-12)] font-medium text-muted-foreground">
          {title}
        </figcaption>
      )}
      {empty ? (
        <div
          style={{ height }}
          className="grid place-items-center rounded-[var(--shape-control)] border border-dashed border-border text-[length:var(--t-12)] text-muted-foreground"
        >
          No data yet
        </div>
      ) : (
        children
      )}
    </figure>
  );
}

const maxOf = (nums: number[]) => Math.max(1e-9, ...nums);
const minOf = (nums: number[]) => Math.min(0, ...nums);
const pathLine = (vals: number[], w: number, h: number, min = minOf(vals), max = maxOf(vals)) => {
  const span = Math.max(1e-9, max - min);
  return vals
    .map((v, i) => {
      const x = vals.length > 1 ? (i / (vals.length - 1)) * w : w / 2;
      const y = h - ((v - min) / span) * (h - 8) - 4;
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
};
const arcPath = (cx: number, cy: number, r: number, a0: number, a1: number) => {
  const x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0);
  const x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
  return `M${x0.toFixed(2)},${y0.toFixed(2)} A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)},${y1.toFixed(2)}`;
};
const heatOpacity = (v: number, max: number) => (0.08 + Math.min(1, Math.max(0, v / Math.max(1e-9, max))) * 0.88).toFixed(2);

/* 1. CalendarHeatmap */
export function CalendarHeatmap({ days, title, className }: { days: { date: string; count: number }[]; title?: string; className?: string }) {
  const max = maxOf(days.map((d) => d.count));
  return (
    <Frame title={title} empty={!days.length} className={className} height={96}>
      <div className="grid grid-flow-col grid-rows-7 gap-[3px] overflow-x-auto">
        {days.map((d) => (
          <span
            key={d.date}
            title={`${d.date}: ${d.count}`}
            className="size-3 rounded-[3px] bg-primary"
            style={{ opacity: d.count > 0 ? heatOpacity(d.count, max) : 0.08 }}
          />
        ))}
      </div>
    </Frame>
  );
}

/* 2. HourDayHeatmap */
export function HourDayHeatmap({ grid, title, className }: { grid: number[][]; title?: string; className?: string }) {
  const max = maxOf(grid.flat());
  return (
    <Frame title={title} empty={!grid.length} className={className} height={112}>
      <div className="grid gap-1">
        {grid.map((row, r) => (
          <div key={r} className="grid gap-1" style={{ gridTemplateColumns: `repeat(${row.length}, minmax(0, 1fr))` }}>
            {row.map((v, c) => (
              <span key={c} title={`r${r} c${c}: ${v}`} className="h-3 rounded-[2px] bg-primary" style={{ opacity: heatOpacity(v, max) }} />
            ))}
          </div>
        ))}
      </div>
    </Frame>
  );
}

/* 3. MatrixHeatmap */
export function MatrixHeatmap({ matrix, labels, title, className }: { matrix: number[][]; labels?: string[]; title?: string; className?: string }) {
  const max = maxOf(matrix.flat().map(Math.abs));
  return (
    <Frame title={title} empty={!matrix.length} className={className}>
      <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${matrix[0]?.length ?? 1}, minmax(0, 1fr))` }}>
        {matrix.flatMap((row, r) =>
          row.map((v, c) => (
            <div
              key={`${r}-${c}`}
              title={`${labels?.[r] ?? r} × ${labels?.[c] ?? c}: ${v}`}
              className="grid h-8 place-items-center rounded-[4px] bg-primary text-[11px] font-medium tabular-nums text-foreground"
              style={{ backgroundColor: `color-mix(in oklab, var(--primary) ${Math.round((Math.abs(v) / max) * 65)}%, transparent)` }}
            >
              {v.toFixed(1)}
            </div>
          )),
        )}
      </div>
    </Frame>
  );
}

/* 4. RadialHeatmap */
export function RadialHeatmap({ values, title, className }: { values: number[]; title?: string; className?: string }) {
  const max = maxOf(values);
  const n = Math.max(1, values.length);
  return (
    <Frame title={title} empty={!values.length} className={className}>
      <svg viewBox="0 0 120 120" className="mx-auto size-36" role="img" aria-label={title ?? "Radial heatmap"}>
        {values.map((v, i) => {
          const a0 = (i / n) * Math.PI * 2 - Math.PI / 2;
          const a1 = ((i + 0.88) / n) * Math.PI * 2 - Math.PI / 2;
          return <path key={i} d={arcPath(60, 60, 44, a0, a1)} fill="none" stroke="var(--primary)" strokeWidth={16} strokeOpacity={heatOpacity(v, max)} />;
        })}
      </svg>
    </Frame>
  );
}

/* 5. TreemapChart */
export function TreemapChart({ items, title, className }: { items: Datum[]; title?: string; className?: string }) {
  const total = Math.max(1e-9, items.reduce((s, d) => s + Math.max(0, d.value), 0));
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <div className="flex h-36 w-full flex-wrap gap-1 overflow-hidden rounded-[var(--shape-control)]">
        {items.map((d, i) => (
          <div
            key={d.label}
            title={`${d.label}: ${d.value}`}
            className="flex min-w-[48px] flex-1 flex-col justify-between rounded-[6px] p-2 text-[11px] text-primary-foreground"
            style={{ flexGrow: Math.max(0.2, (d.value / total) * 10), background: col(i, d.color) }}
          >
            <span className="truncate font-medium">{d.label}</span>
            <span className="tabular-nums opacity-85">{d.value}</span>
          </div>
        ))}
      </div>
    </Frame>
  );
}

/* 6. SunburstChart */
export function SunburstChart({ rings, title, className }: { rings: Datum[][]; title?: string; className?: string }) {
  return (
    <Frame title={title} empty={!rings.length} className={className}>
      <svg viewBox="0 0 120 120" className="mx-auto size-40" role="img" aria-label={title ?? "Sunburst chart"}>
        {rings.map((ring, ri) => {
          const total = Math.max(1e-9, ring.reduce((s, d) => s + Math.max(0, d.value), 0));
          let a = -Math.PI / 2;
          return ring.map((d, i) => {
            const span = (Math.max(0, d.value) / total) * Math.PI * 2;
            const p = arcPath(60, 60, 18 + ri * 14, a, a + Math.max(0.02, span - 0.04));
            a += span;
            return <path key={`${ri}-${i}`} d={p} fill="none" stroke={col(i + ri, d.color)} strokeWidth={11} />;
          });
        })}
      </svg>
    </Frame>
  );
}

/* 7. SankeyDiagram */
export function SankeyDiagram({ links, title, className }: { links: FlowLink[]; title?: string; className?: string }) {
  const sources = [...new Set(links.map((l) => l.source))];
  const targets = [...new Set(links.map((l) => l.target))];
  const max = maxOf(links.map((l) => l.value));
  const yOf = (list: string[], id: string) => ((list.indexOf(id) + 0.5) / Math.max(1, list.length)) * 120;
  return (
    <Frame title={title} empty={!links.length} className={className}>
      <svg viewBox="0 0 320 120" className="h-32 w-full" role="img" aria-label={title ?? "Sankey diagram"}>
        {links.map((l, i) => {
          const y0 = yOf(sources, l.source), y1 = yOf(targets, l.target);
          return <path key={i} d={`M60,${y0} C160,${y0} 160,${y1} 260,${y1}`} fill="none" stroke={col(i)} strokeOpacity={0.55} strokeWidth={Math.max(2, (l.value / max) * 16)} />;
        })}
        {sources.map((s) => <text key={`s-${s}`} x={4} y={yOf(sources, s) + 4} className="fill-foreground text-[10px]">{s}</text>)}
        {targets.map((t) => <text key={`t-${t}`} x={268} y={yOf(targets, t) + 4} className="fill-foreground text-[10px]">{t}</text>)}
      </svg>
    </Frame>
  );
}

/* 8. FunnelChart */
export function FunnelChart({ steps, title, className }: { steps: Datum[]; title?: string; className?: string }) {
  const max = maxOf(steps.map((s) => s.value));
  return (
    <Frame title={title} empty={!steps.length} className={className}>
      <div className="space-y-1.5">
        {steps.map((s, i) => (
          <div key={s.label} className="flex items-center gap-2 text-[length:var(--t-12)]">
            <span className="w-24 truncate text-muted-foreground">{s.label}</span>
            <div className="h-6 flex-1 rounded-[5px] bg-secondary/40">
              <div className="mx-auto h-full rounded-[5px]" style={{ width: `${(s.value / max) * 100}%`, background: col(i, s.color) }} />
            </div>
            <span className="w-12 text-right font-medium tabular-nums">{s.value}</span>
          </div>
        ))}
      </div>
    </Frame>
  );
}

/* 9. WaterfallChart */
export function WaterfallChart({ items, title, className }: { items: Datum[]; title?: string; className?: string }) {
  let run = 0;
  const pts = items.map((d) => { const start = run; run += d.value; return { ...d, start, end: run }; });
  const lo = Math.min(0, ...pts.flatMap((p) => [p.start, p.end]));
  const hi = Math.max(1e-9, ...pts.flatMap((p) => [p.start, p.end]));
  const span = hi - lo;
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <div className="flex h-36 items-end gap-1.5">
        {pts.map((p) => {
          const bottom = ((Math.min(p.start, p.end) - lo) / span) * 100;
          const height = Math.max(2, (Math.abs(p.value) / span) * 100);
          return (
            <div key={p.label} className="relative h-full flex-1" title={`${p.label}: ${p.value}`}>
              <div className="absolute inset-x-0 rounded-[4px]" style={{ bottom: `${bottom}%`, height: `${height}%`, background: p.value >= 0 ? "var(--success)" : "var(--destructive)" }} />
            </div>
          );
        })}
      </div>
    </Frame>
  );
}

/* 10. AreaChart */
export function AreaChart({ values, title, color, className }: { values: number[]; title?: string; color?: string; className?: string }) {
  const id = useId();
  const d = pathLine(values, 320, 110);
  const stroke = col(0, color);
  return (
    <Frame title={title} empty={!values.length} className={className}>
      <svg viewBox="0 0 320 110" className="h-28 w-full" preserveAspectRatio="none" role="img" aria-label={title ?? "Area chart"}>
        <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={stroke} stopOpacity="0.32" /><stop offset="100%" stopColor={stroke} stopOpacity="0" /></linearGradient></defs>
        <path d={`${d} L320,110 L0,110 Z`} fill={`url(#${id})`} />
        <path d={d} fill="none" stroke={stroke} strokeWidth={1.8} />
      </svg>
    </Frame>
  );
}

/* 11. StackedAreaChart */
export function StackedAreaChart({ series, title, className }: { series: Series[]; title?: string; className?: string }) {
  const len = series[0]?.values.length ?? 0;
  const totals = Array.from({ length: len }, (_, i) => series.reduce((s, se) => s + (se.values[i] ?? 0), 0));
  const max = maxOf(totals);
  const acc = new Array<number>(len).fill(0);
  return (
    <Frame title={title} empty={!len} className={className}>
      <svg viewBox="0 0 320 110" className="h-28 w-full" preserveAspectRatio="none" role="img" aria-label={title ?? "Stacked area chart"}>
        {series.map((se, si) => {
          const base = [...acc];
          const top = se.values.map((v, i) => { acc[i] = (acc[i] ?? 0) + v; return acc[i]!; });
          const fwd = top.map((v, i) => `${i === 0 ? "M" : "L"}${((i / Math.max(1, len - 1)) * 320).toFixed(1)},${(110 - (v / max) * 102).toFixed(1)}`).join(" ");
          const rev = base.map((v, i) => `L${((i / Math.max(1, len - 1)) * 320).toFixed(1)},${(110 - (v / max) * 102).toFixed(1)}`).reverse().join(" ");
          return <path key={se.name} d={`${fwd} ${rev} Z`} fill={col(si, se.color)} fillOpacity={0.5} />;
        })}
      </svg>
    </Frame>
  );
}

/* 12. LineChart */
export function LineChart({ values, title, color, className }: { values: number[]; title?: string; color?: string; className?: string }) {
  return (
    <Frame title={title} empty={!values.length} className={className}>
      <svg viewBox="0 0 320 110" className="h-28 w-full" preserveAspectRatio="none" role="img" aria-label={title ?? "Line chart"}>
        <path d={pathLine(values, 320, 110)} fill="none" stroke={col(0, color)} strokeWidth={1.8} />
      </svg>
    </Frame>
  );
}

/* 13. MultiLineChart */
export function MultiLineChart({ series, title, className }: { series: Series[]; title?: string; className?: string }) {
  const flat = series.flatMap((s) => s.values);
  const min = minOf(flat), max = maxOf(flat);
  return (
    <Frame title={title} empty={!flat.length} className={className}>
      <svg viewBox="0 0 320 110" className="h-28 w-full" preserveAspectRatio="none" role="img" aria-label={title ?? "Multi line chart"}>
        {series.map((s, i) => <path key={s.name} d={pathLine(s.values, 320, 110, min, max)} fill="none" stroke={col(i, s.color)} strokeWidth={1.7} />)}
      </svg>
    </Frame>
  );
}

/* 14. VerticalBarChart */
export function VerticalBarChart({ items, title, className }: { items: Datum[]; title?: string; className?: string }) {
  const max = maxOf(items.map((d) => d.value));
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <div className="flex h-36 items-end gap-1.5">
        {items.map((d, i) => (
          <div key={d.label} className="flex h-full flex-1 flex-col items-center justify-end gap-1" title={`${d.label}: ${d.value}`}>
            <div className="w-full rounded-t-[4px]" style={{ height: `${(d.value / max) * 100}%`, background: col(i, d.color) }} />
            <span className="max-w-full truncate text-[10px] text-muted-foreground">{d.label}</span>
          </div>
        ))}
      </div>
    </Frame>
  );
}

/* 15. HorizontalBarChart */
export function HorizontalBarChart({ items, title, className }: { items: Datum[]; title?: string; className?: string }) {
  const max = maxOf(items.map((d) => d.value));
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <div className="space-y-1.5">
        {items.map((d, i) => (
          <div key={d.label} className="flex items-center gap-2 text-[length:var(--t-12)]">
            <span className="w-24 truncate text-muted-foreground">{d.label}</span>
            <div className="h-2.5 flex-1 rounded-full bg-secondary"><div className="h-full rounded-full" style={{ width: `${(d.value / max) * 100}%`, background: col(i, d.color) }} /></div>
            <span className="w-12 text-right tabular-nums">{d.value}</span>
          </div>
        ))}
      </div>
    </Frame>
  );
}

/* 16. StackedBarChart */
export function StackedBarChart({ categories, series, title, className }: { categories: string[]; series: Series[]; title?: string; className?: string }) {
  const max = maxOf(categories.map((_, ci) => series.reduce((s, se) => s + (se.values[ci] ?? 0), 0)));
  return (
    <Frame title={title} empty={!categories.length} className={className}>
      <div className="flex h-32 items-end gap-2">
        {categories.map((cat, ci) => (
          <div key={cat} className="flex h-full flex-1 flex-col justify-end gap-0.5">
            <div className="flex flex-col-reverse overflow-hidden rounded-[4px]" style={{ height: `${(series.reduce((s, se) => s + (se.values[ci] ?? 0), 0) / max) * 100}%` }}>
              {series.map((se, si) => <div key={se.name} style={{ flexGrow: se.values[ci] ?? 0, background: col(si, se.color) }} />)}
            </div>
            <span className="truncate text-center text-[10px] text-muted-foreground">{cat}</span>
          </div>
        ))}
      </div>
    </Frame>
  );
}

/* 17. GroupedBarChart */
export function GroupedBarChart({ categories, series, title, className }: { categories: string[]; series: Series[]; title?: string; className?: string }) {
  const max = maxOf(series.flatMap((s) => s.values));
  return (
    <Frame title={title} empty={!categories.length} className={className}>
      <div className="flex h-32 items-end gap-3">
        {categories.map((cat, ci) => (
          <div key={cat} className="flex h-full flex-1 flex-col justify-end gap-1">
            <div className="flex flex-1 items-end gap-0.5">
              {series.map((se, si) => <div key={se.name} className="flex-1 rounded-t-[3px]" style={{ height: `${((se.values[ci] ?? 0) / max) * 100}%`, background: col(si, se.color) }} />)}
            </div>
            <span className="truncate text-center text-[10px] text-muted-foreground">{cat}</span>
          </div>
        ))}
      </div>
    </Frame>
  );
}

/* 18. DonutChart (max 5 slices) */
export function DonutChart({ items, title, className }: { items: Datum[]; title?: string; className?: string }) {
  const slices = items.slice(0, 5);
  const total = Math.max(1e-9, slices.reduce((s, d) => s + Math.max(0, d.value), 0));
  let a = -Math.PI / 2;
  return (
    <Frame title={title} empty={!slices.length} className={className}>
      <div className="flex items-center gap-4">
        <svg viewBox="0 0 100 100" className="size-28 shrink-0" role="img" aria-label={title ?? "Donut chart"}>
          {slices.map((d, i) => {
            const span = (Math.max(0, d.value) / total) * Math.PI * 2;
            const path = arcPath(50, 50, 36, a, a + Math.max(0.02, span - 0.05));
            a += span;
            return <path key={d.label} d={path} fill="none" stroke={col(i, d.color)} strokeWidth={12} />;
          })}
        </svg>
        <ul className="min-w-0 flex-1 space-y-1 text-[length:var(--t-12)]">
          {slices.map((d, i) => (
            <li key={d.label} className="flex items-center gap-2"><span className="size-2 shrink-0 rounded-full" style={{ background: col(i, d.color) }} /><span className="truncate text-muted-foreground">{d.label}</span><span className="ml-auto tabular-nums">{d.value}</span></li>
          ))}
        </ul>
      </div>
    </Frame>
  );
}

/* 19. PieChart */
export function PieChart({ items, title, className }: { items: Datum[]; title?: string; className?: string }) {
  const total = Math.max(1e-9, items.reduce((s, d) => s + Math.max(0, d.value), 0));
  let a = -Math.PI / 2;
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <svg viewBox="0 0 100 100" className="mx-auto size-28" role="img" aria-label={title ?? "Pie chart"}>
        {items.map((d, i) => {
          const span = (Math.max(0, d.value) / total) * Math.PI * 2;
          const x0 = 50 + 44 * Math.cos(a), y0 = 50 + 44 * Math.sin(a);
          a += span;
          const x1 = 50 + 44 * Math.cos(a), y1 = 50 + 44 * Math.sin(a);
          return <path key={d.label} d={`M50,50 L${x0},${y0} A44,44 0 ${span > Math.PI ? 1 : 0} 1 ${x1},${y1} Z`} fill={col(i, d.color)} />;
        })}
      </svg>
    </Frame>
  );
}

/* 20. RadarChart */
export function RadarChart({ items, title, className }: { items: Datum[]; title?: string; className?: string }) {
  const max = maxOf(items.map((d) => d.max ?? d.value));
  const pts = items.map((d, i) => {
    const a = (i / Math.max(1, items.length)) * Math.PI * 2 - Math.PI / 2;
    const r = (d.value / max) * 40;
    return `${(60 + r * Math.cos(a)).toFixed(1)},${(60 + r * Math.sin(a)).toFixed(1)}`;
  }).join(" ");
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <svg viewBox="0 0 120 120" className="mx-auto size-36" role="img" aria-label={title ?? "Radar chart"}>
        <circle cx={60} cy={60} r={40} fill="none" stroke="var(--border)" />
        <circle cx={60} cy={60} r={20} fill="none" stroke="var(--border)" />
        <polygon points={pts} fill="var(--primary)" fillOpacity={0.22} stroke="var(--primary)" strokeWidth={1.6} />
      </svg>
    </Frame>
  );
}

/* 21. RadialBarChart */
export function RadialBarChart({ items, title, className }: { items: Datum[]; title?: string; className?: string }) {
  const max = maxOf(items.map((d) => d.max ?? d.value));
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <svg viewBox="0 0 120 120" className="mx-auto size-36" role="img" aria-label={title ?? "Radial bar chart"}>
        {items.slice(0, 5).map((d, i) => {
          const span = Math.max(0.05, (d.value / max) * Math.PI * 1.75);
          return <path key={d.label} d={arcPath(60, 60, 18 + i * 9, -Math.PI / 2, -Math.PI / 2 + span)} fill="none" stroke={col(i, d.color)} strokeWidth={6} strokeLinecap="round" />;
        })}
      </svg>
    </Frame>
  );
}

/* 22. GaugeChart */
export function GaugeChart({ value, max = 100, label, className }: { value: number; max?: number; label?: string; className?: string }) {
  const ratio = Math.min(1, Math.max(0, value / Math.max(1e-9, max)));
  return (
    <Frame title={label} className={className} height={96}>
      <svg viewBox="0 0 120 72" className="mx-auto h-20 w-36" role="img" aria-label={`${label ?? "Gauge"}: ${value}/${max}`}>
        <path d={arcPath(60, 62, 46, Math.PI, Math.PI * 2)} fill="none" stroke="var(--secondary)" strokeWidth={10} strokeLinecap="round" />
        <path d={arcPath(60, 62, 46, Math.PI, Math.PI + ratio * Math.PI)} fill="none" stroke="var(--primary)" strokeWidth={10} strokeLinecap="round" />
        <text x={60} y={56} textAnchor="middle" className="fill-foreground text-[16px] font-semibold tabular-nums">{value}</text>
      </svg>
    </Frame>
  );
}

/* 23. ScatterPlot */
export function ScatterPlot({ points, title, className }: { points: Point[]; title?: string; className?: string }) {
  const mx = maxOf(points.map((p) => p.x)), my = maxOf(points.map((p) => p.y));
  return (
    <Frame title={title} empty={!points.length} className={className}>
      <svg viewBox="0 0 320 120" className="h-32 w-full" role="img" aria-label={title ?? "Scatter plot"}>
        {points.map((p, i) => <circle key={i} cx={12 + (p.x / mx) * 296} cy={108 - (p.y / my) * 96} r={3.5} fill="var(--primary)" fillOpacity={0.8}><title>{p.label ?? `(${p.x}, ${p.y})`}</title></circle>)}
      </svg>
    </Frame>
  );
}

/* 24. BubbleChart */
export function BubbleChart({ points, title, className }: { points: Point[]; title?: string; className?: string }) {
  const mx = maxOf(points.map((p) => p.x)), my = maxOf(points.map((p) => p.y)), ms = maxOf(points.map((p) => p.size ?? 1));
  return (
    <Frame title={title} empty={!points.length} className={className}>
      <svg viewBox="0 0 320 120" className="h-32 w-full" role="img" aria-label={title ?? "Bubble chart"}>
        {points.map((p, i) => <circle key={i} cx={20 + (p.x / mx) * 280} cy={104 - (p.y / my) * 88} r={4 + ((p.size ?? 1) / ms) * 14} fill={col(i)} fillOpacity={0.45} stroke={col(i)}><title>{p.label ?? `${p.x}, ${p.y}`}</title></circle>)}
      </svg>
    </Frame>
  );
}

/* 25. BoxPlot */
export function BoxPlot({ items, title, className }: { items: { label: string; min: number; q1: number; med: number; q3: number; max: number }[]; title?: string; className?: string }) {
  const lo = minOf(items.map((i) => i.min)), hi = maxOf(items.map((i) => i.max)), span = Math.max(1e-9, hi - lo);
  const y = (v: number) => 104 - ((v - lo) / span) * 92;
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <svg viewBox={`0 0 ${Math.max(120, items.length * 64)} 120`} className="h-32 w-full" role="img" aria-label={title ?? "Box plot"}>
        {items.map((d, i) => { const x = 32 + i * 64; return (
          <g key={d.label}>
            <line x1={x} x2={x} y1={y(d.min)} y2={y(d.max)} stroke="var(--muted-foreground)" />
            <rect x={x - 14} y={y(d.q3)} width={28} height={Math.max(2, y(d.q1) - y(d.q3))} rx={3} fill="var(--secondary)" stroke="var(--primary)" />
            <line x1={x - 14} x2={x + 14} y1={y(d.med)} y2={y(d.med)} stroke="var(--foreground)" strokeWidth={2} />
          </g>
        ); })}
      </svg>
    </Frame>
  );
}

/* 26. ViolinPlot */
export function ViolinPlot({ bins, title, className }: { bins: number[]; title?: string; className?: string }) {
  const max = maxOf(bins);
  const pts = [
    ...bins.map((b, i) => `${(60 + (b / max) * 40).toFixed(1)},${(10 + (i / Math.max(1, bins.length - 1)) * 100).toFixed(1)}`),
    ...[...bins].reverse().map((b, i) => `${(60 - (b / max) * 40).toFixed(1)},${(110 - (i / Math.max(1, bins.length - 1)) * 100).toFixed(1)}`),
  ].join(" ");
  return <Frame title={title} empty={!bins.length} className={className}><svg viewBox="0 0 120 120" className="mx-auto size-32" role="img" aria-label={title ?? "Violin plot"}><polygon points={pts} fill="var(--primary)" fillOpacity={0.28} stroke="var(--primary)" /></svg></Frame>;
}

/* 27. HistogramChart */
export function HistogramChart({ bins, title, className }: { bins: number[]; title?: string; className?: string }) {
  return <VerticalBarChart title={title} className={className} items={bins.map((v, i) => ({ label: String(i + 1), value: v }))} />;
}

/* 28. CandlestickChart */
export function CandlestickChart({ candles, title, className }: { candles: Candle[]; title?: string; className?: string }) {
  const lo = Math.min(...candles.map((c) => c.low), 0), hi = maxOf(candles.map((c) => c.high)), span = Math.max(1e-9, hi - lo);
  const y = (v: number) => 108 - ((v - lo) / span) * 96;
  return (
    <Frame title={title} empty={!candles.length} className={className}>
      <svg viewBox={`0 0 ${Math.max(120, candles.length * 24)} 120`} className="h-32 w-full" role="img" aria-label={title ?? "Candlestick chart"}>
        {candles.map((c, i) => {
          const x = 12 + i * 24, up = c.close >= c.open, color = up ? "var(--success)" : "var(--destructive)";
          return <g key={c.label}><line x1={x} x2={x} y1={y(c.high)} y2={y(c.low)} stroke={color} /><rect x={x - 6} y={y(Math.max(c.open, c.close))} width={12} height={Math.max(2, Math.abs(y(c.open) - y(c.close)))} fill={color} rx={1} /></g>;
        })}
      </svg>
    </Frame>
  );
}

/* 29. RangeAreaChart */
export function RangeAreaChart({ ranges, title, className }: { ranges: { min: number; max: number }[]; title?: string; className?: string }) {
  const hi = maxOf(ranges.map((r) => r.max)), lo = minOf(ranges.map((r) => r.min)), span = Math.max(1e-9, hi - lo);
  const x = (i: number) => (i / Math.max(1, ranges.length - 1)) * 320;
  const y = (v: number) => 108 - ((v - lo) / span) * 96;
  const fwd = ranges.map((r, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(r.max).toFixed(1)}`).join(" ");
  const rev = ranges.map((r, i) => `L${x(i).toFixed(1)},${y(r.min).toFixed(1)}`).reverse().join(" ");
  return <Frame title={title} empty={!ranges.length} className={className}><svg viewBox="0 0 320 120" className="h-28 w-full" preserveAspectRatio="none" role="img" aria-label={title ?? "Range area chart"}><path d={`${fwd} ${rev} Z`} fill="var(--primary)" fillOpacity={0.22} /></svg></Frame>;
}

/* 30. BumpChart */
export function BumpChart({ series, title, className }: { series: Series[]; title?: string; className?: string }) {
  return <MultiLineChart series={series} title={title} className={className} />;
}

/* 31. SlopeChart */
export function SlopeChart({ items, title, className }: { items: { label: string; before: number; after: number }[]; title?: string; className?: string }) {
  const max = maxOf(items.flatMap((i) => [i.before, i.after]));
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <svg viewBox="0 0 260 120" className="h-32 w-full" role="img" aria-label={title ?? "Slope chart"}>
        {items.map((d, i) => {
          const y0 = 108 - (d.before / max) * 92, y1 = 108 - (d.after / max) * 92;
          return <g key={d.label}><line x1={60} y1={y0} x2={200} y2={y1} stroke={col(i)} strokeWidth={2} /><circle cx={60} cy={y0} r={3} fill={col(i)} /><circle cx={200} cy={y1} r={3} fill={col(i)} /><text x={54} y={y0 + 3} textAnchor="end" className="fill-muted-foreground text-[9px]">{d.label}</text></g>;
        })}
      </svg>
    </Frame>
  );
}

/* 32. Streamgraph */
export function Streamgraph({ series, title, className }: { series: Series[]; title?: string; className?: string }) {
  return <StackedAreaChart series={series} title={title} className={className} />;
}

/* 33. ChordDiagram */
export function ChordDiagram({ labels, links, title, className }: { labels: string[]; links: FlowLink[]; title?: string; className?: string }) {
  const pos = (id: string) => { const a = (Math.max(0, labels.indexOf(id)) / Math.max(1, labels.length)) * Math.PI * 2 - Math.PI / 2; return [60 + 44 * Math.cos(a), 60 + 44 * Math.sin(a)] as const; };
  return (
    <Frame title={title} empty={!links.length} className={className}>
      <svg viewBox="0 0 120 120" className="mx-auto size-36" role="img" aria-label={title ?? "Chord diagram"}>
        <circle cx={60} cy={60} r={44} fill="none" stroke="var(--border)" strokeWidth={4} />
        {links.map((l, i) => { const [x0, y0] = pos(l.source), [x1, y1] = pos(l.target); return <path key={i} d={`M${x0},${y0} Q60,60 ${x1},${y1}`} fill="none" stroke={col(i)} strokeOpacity={0.5} strokeWidth={Math.max(1, l.value / 10)} />; })}
      </svg>
    </Frame>
  );
}

/* 34. NetworkGraph */
export function NetworkGraph({ nodes, edges, title, className }: { nodes: { id: string; x: number; y: number; label?: string }[]; edges: { from: string; to: string }[]; title?: string; className?: string }) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return (
    <Frame title={title} empty={!nodes.length} className={className}>
      <svg viewBox="0 0 320 140" className="h-36 w-full" role="img" aria-label={title ?? "Network graph"}>
        {edges.map((e, i) => { const a = byId.get(e.from), b = byId.get(e.to); if (!a || !b) return null; return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="var(--border)" strokeWidth={1.2} />; })}
        {nodes.map((n) => <g key={n.id}><circle cx={n.x} cy={n.y} r={6} fill="var(--primary)" /><text x={n.x + 9} y={n.y + 3} className="fill-foreground text-[9px]">{n.label ?? n.id}</text></g>)}
      </svg>
    </Frame>
  );
}

/* 35. TreeDiagram */
export function TreeDiagram({ root, title, className }: { root?: TreeNode; title?: string; className?: string }) {
  const render = (n: TreeNode) => (
    <li key={n.id} className="border-l border-border pl-3 py-1">
      <div className="text-[length:var(--t-12)] font-medium text-foreground">{n.label}{n.value !== undefined && <span className="ml-2 tabular-nums text-muted-foreground">{n.value}</span>}</div>
      {n.children?.length ? <ul className="mt-1 space-y-0.5">{n.children.map(render)}</ul> : null}
    </li>
  );
  return <Frame title={title} empty={!root} className={className}>{root && <ul>{render(root)}</ul>}</Frame>;
}

/* 36. GanttChart */
export function GanttChart({ items, title, className }: { items: GanttItem[]; title?: string; className?: string }) {
  const max = maxOf(items.map((i) => i.end));
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <div className="space-y-1.5">
        {items.map((it) => (
          <div key={it.id} className="flex items-center gap-2 text-[length:var(--t-12)]">
            <span className="w-24 truncate text-muted-foreground">{it.label}</span>
            <div className="relative h-5 flex-1 rounded bg-secondary/40">
              <div className="absolute inset-y-0 rounded bg-primary/80" style={{ left: `${(it.start / max) * 100}%`, width: `${Math.max(4, ((it.end - it.start) / max) * 100)}%` }} />
            </div>
          </div>
        ))}
      </div>
    </Frame>
  );
}

/* 37. TimelineChart */
export function TimelineChart({ items, title, className }: { items: TimelineItem[]; title?: string; className?: string }) {
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <ol className="space-y-2 border-l border-border pl-4">
        {items.map((it) => (
          <li key={it.id} className="relative">
            <span className="absolute -left-[21px] top-1.5 size-2 rounded-full bg-primary" />
            <div className="flex items-baseline justify-between gap-2 text-[length:var(--t-12)]"><span className="font-medium text-foreground">{it.label}</span><span className="tabular-nums text-muted-foreground">{it.time}</span></div>
            {it.detail && <p className="text-[11px] text-muted-foreground">{it.detail}</p>}
          </li>
        ))}
      </ol>
    </Frame>
  );
}

/* 38. Sparkline */
export function Sparkline({ values, color, className }: { values: number[]; color?: string; className?: string }) {
  if (!values.length) return null;
  return <svg viewBox="0 0 80 24" className={cn("h-6 w-20", className)} aria-hidden><path d={pathLine(values, 80, 24)} fill="none" stroke={col(0, color)} strokeWidth={1.6} /></svg>;
}

/* 39. SparkBar */
export function SparkBar({ values, color, className }: { values: number[]; color?: string; className?: string }) {
  if (!values.length) return null;
  const max = maxOf(values);
  return <div className={cn("flex h-6 w-20 items-end gap-[2px]", className)} aria-hidden>{values.map((v, i) => <span key={i} className="flex-1 rounded-t-[1px]" style={{ height: `${Math.max(10, (v / max) * 100)}%`, background: col(0, color) }} />)}</div>;
}

/* 40. SparkArea */
export function SparkArea({ values, color, className }: { values: number[]; color?: string; className?: string }) {
  if (!values.length) return null;
  const d = pathLine(values, 80, 24);
  return <svg viewBox="0 0 80 24" className={cn("h-6 w-20", className)} aria-hidden><path d={`${d} L80,24 L0,24 Z`} fill={col(0, color)} fillOpacity={0.22} /><path d={d} fill="none" stroke={col(0, color)} strokeWidth={1.4} /></svg>;
}

/* 41. ChoroplethMap (region grid heat representation) */
export function ChoroplethMap({ regions, title, className }: { regions: Datum[]; title?: string; className?: string }) {
  const max = maxOf(regions.map((r) => r.value));
  return <Frame title={title} empty={!regions.length} className={className}><div className="grid grid-cols-4 gap-1">{regions.map((r) => <div key={r.label} title={`${r.label}: ${r.value}`} className="rounded-[5px] p-2 text-[11px] font-medium text-foreground" style={{ backgroundColor: `color-mix(in oklab, var(--primary) ${Math.round((r.value / max) * 65)}%, var(--secondary))` }}>{r.label}</div>)}</div></Frame>;
}

/* 42. BubbleMap */
export function BubbleMap({ pins, title, className }: { pins: Point[]; title?: string; className?: string }) {
  return <BubbleChart points={pins} title={title} className={className} />;
}

/* 43. CohortRetentionGrid */
export function CohortRetentionGrid({ rows, title, className }: { rows: { cohort: string; pct: number[] }[]; title?: string; className?: string }) {
  return (
    <Frame title={title} empty={!rows.length} className={className}>
      <div className="space-y-1 text-[11px] tabular-nums">
        {rows.map((r) => (
          <div key={r.cohort} className="flex items-center gap-1">
            <span className="w-16 truncate text-muted-foreground">{r.cohort}</span>
            {r.pct.map((p, i) => <span key={i} className="flex-1 rounded-[3px] py-1 text-center text-foreground" style={{ backgroundColor: `color-mix(in oklab, var(--primary) ${Math.round(p * 0.65)}%, transparent)` }}>{p}%</span>)}
          </div>
        ))}
      </div>
    </Frame>
  );
}

/* 44. MarimekkoChart */
export function MarimekkoChart({ items, title, className }: { items: { label: string; width: number; parts: number[] }[]; title?: string; className?: string }) {
  const tw = Math.max(1e-9, items.reduce((s, i) => s + i.width, 0));
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <div className="flex h-32 gap-0.5">
        {items.map((it) => {
          const tp = Math.max(1e-9, it.parts.reduce((s, p) => s + p, 0));
          return <div key={it.label} className="flex h-full flex-col gap-0.5" style={{ width: `${(it.width / tw) * 100}%` }}>{it.parts.map((p, i) => <div key={i} className="rounded-[2px]" style={{ flexGrow: p / tp, background: col(i) }} />)}</div>;
        })}
      </div>
    </Frame>
  );
}

/* 45. ParallelCoordinates */
export function ParallelCoordinates({ axes, rows, title, className }: { axes: string[]; rows: number[][]; title?: string; className?: string }) {
  const maxes = axes.map((_, ai) => maxOf(rows.map((r) => r[ai] ?? 0)));
  return (
    <Frame title={title} empty={!rows.length} className={className}>
      <svg viewBox="0 0 320 120" className="h-32 w-full" role="img" aria-label={title ?? "Parallel coordinates"}>
        {axes.map((a, ai) => { const x = 20 + (ai / Math.max(1, axes.length - 1)) * 280; return <line key={a} x1={x} x2={x} y1={12} y2={108} stroke="var(--border)" />; })}
        {rows.map((r, ri) => <path key={ri} d={r.map((v, ai) => `${ai === 0 ? "M" : "L"}${(20 + (ai / Math.max(1, axes.length - 1)) * 280).toFixed(1)},${(108 - (v / maxes[ai]!) * 96).toFixed(1)}`).join(" ")} fill="none" stroke={col(ri)} strokeOpacity={0.6} />)}
      </svg>
    </Frame>
  );
}

/* 46. RidgelinePlot */
export function RidgelinePlot({ series, title, className }: { series: Series[]; title?: string; className?: string }) {
  return (
    <Frame title={title} empty={!series.length} className={className}>
      <div className="space-y-[-14px]">
        {series.map((s, i) => <SparkArea key={s.name} values={s.values} color={col(i, s.color)} className="h-10 w-full" />)}
      </div>
    </Frame>
  );
}

/* 47. LollipopChart */
export function LollipopChart({ items, title, className }: { items: Datum[]; title?: string; className?: string }) {
  const max = maxOf(items.map((d) => d.value));
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <div className="space-y-2">{items.map((d, i) => <div key={d.label} className="flex items-center gap-2 text-[length:var(--t-12)]"><span className="w-24 truncate text-muted-foreground">{d.label}</span><div className="relative flex flex-1 items-center"><div className="h-[2px]" style={{ width: `${(d.value / max) * 100}%`, background: col(i, d.color) }} /><span className="size-2.5 shrink-0 rounded-full" style={{ background: col(i, d.color) }} /></div><span className="w-10 text-right tabular-nums">{d.value}</span></div>)}</div>
    </Frame>
  );
}

/* 48. DumbbellChart */
export function DumbbellChart({ items, title, className }: { items: { label: string; min: number; max: number }[]; title?: string; className?: string }) {
  const hi = maxOf(items.map((i) => i.max));
  return (
    <Frame title={title} empty={!items.length} className={className}>
      <div className="space-y-2">{items.map((d) => <div key={d.label} className="flex items-center gap-2 text-[length:var(--t-12)]"><span className="w-24 truncate text-muted-foreground">{d.label}</span><div className="relative h-3 flex-1"><div className="absolute top-1/2 h-[2px] -translate-y-1/2 bg-border" style={{ left: `${(d.min / hi) * 100}%`, width: `${((d.max - d.min) / hi) * 100}%` }} /><span className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-muted-foreground" style={{ left: `${(d.min / hi) * 100}%` }} /><span className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary" style={{ left: `${(d.max / hi) * 100}%` }} /></div></div>)}</div>
    </Frame>
  );
}

/* 49. BulletChart */
export function BulletChart({ label, value, target, max = 100, className }: { label: string; value: number; target: number; max?: number; className?: string }) {
  return (
    <div className={cn("space-y-1", className)}>
      <div className="flex justify-between text-[length:var(--t-12)]"><span className="text-muted-foreground">{label}</span><span className="tabular-nums font-medium">{value} / {target}</span></div>
      <div className="relative h-4 rounded-[4px] bg-secondary">
        <div className="h-full rounded-[4px] bg-primary" style={{ width: `${Math.min(100, (value / max) * 100)}%` }} />
        <span className="absolute inset-y-0 w-[2px] bg-foreground" style={{ left: `${Math.min(100, (target / max) * 100)}%` }} />
      </div>
    </div>
  );
}

/* 50. WaffleChart */
export function WaffleChart({ pct, title, className }: { pct: number; title?: string; className?: string }) {
  const filled = Math.round(Math.min(100, Math.max(0, pct)));
  return (
    <Frame title={title} className={className} height={112}>
      <div className="grid w-fit grid-cols-10 gap-[2px]" role="img" aria-label={`${title ?? "Waffle"}: ${filled}%`}>
        {Array.from({ length: 100 }, (_, i) => <span key={i} className={cn("size-2.5 rounded-[2px]", i < filled ? "bg-primary" : "bg-secondary")} />)}
      </div>
    </Frame>
  );
}
