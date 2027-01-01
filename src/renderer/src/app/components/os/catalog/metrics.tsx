"use client";

/* ============================================================================
   CATALOG · B. KPI, Metric, Progress (51–70)
   ========================================================================= */

import type { ComponentType, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Sparkline, type Datum } from "./charts";

/* 51. KpiCard */
export function KpiCard({ label, value, subtitle, className }: { label: string; value: string | number; subtitle?: string; className?: string }) {
  return (
    <div className={cn("rounded-[12px] border border-border bg-card p-4", className)}>
      <div className="text-[length:var(--t-12)] font-medium text-muted-foreground">{label}</div>
      <div className="mt-1 text-[24px] font-semibold tracking-[-0.02em] tabular-nums text-foreground">{value}</div>
      {subtitle && <div className="mt-0.5 text-[length:var(--t-11)] text-muted-foreground">{subtitle}</div>}
    </div>
  );
}

/* 52. KpiSparklineCard */
export function KpiSparklineCard({ label, value, values, className }: { label: string; value: string | number; values: number[]; className?: string }) {
  return (
    <div className={cn("flex items-end justify-between gap-3 rounded-[12px] border border-border bg-card p-4", className)}>
      <div>
        <div className="text-[length:var(--t-12)] font-medium text-muted-foreground">{label}</div>
        <div className="mt-1 text-[22px] font-semibold tabular-nums text-foreground">{value}</div>
      </div>
      <Sparkline values={values} />
    </div>
  );
}

/* 60. DeltaBadge */
export function DeltaBadge({ delta, className }: { delta: number; className?: string }) {
  const tone = delta > 0 ? "text-success bg-success/12" : delta < 0 ? "text-destructive bg-destructive/12" : "text-muted-foreground bg-secondary";
  return <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums", tone, className)}>{delta > 0 ? `+${delta}%` : `${delta}%`}</span>;
}

/* 53. KpiDeltaCard */
export function KpiDeltaCard({ label, value, delta, className }: { label: string; value: string | number; delta: number; className?: string }) {
  return (
    <div className={cn("rounded-[12px] border border-border bg-card p-4", className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[length:var(--t-12)] font-medium text-muted-foreground">{label}</span>
        <DeltaBadge delta={delta} />
      </div>
      <div className="mt-1 text-[24px] font-semibold tabular-nums text-foreground">{value}</div>
    </div>
  );
}

/* 54. MetricProgressCard */
export function MetricProgressCard({ label, current, target, unit = "", className }: { label: string; current: number; target: number; unit?: string; className?: string }) {
  const pct = Math.min(100, Math.round((current / Math.max(1e-9, target)) * 100));
  return (
    <div className={cn("rounded-[12px] border border-border bg-card p-4", className)}>
      <div className="flex items-baseline justify-between text-[length:var(--t-12)]">
        <span className="font-medium text-muted-foreground">{label}</span>
        <span className="tabular-nums text-foreground">{current}{unit} / {target}{unit}</span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-secondary"><div className="h-full rounded-full bg-primary transition-[width] duration-200" style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

/* 55. ProgressRing */
export function ProgressRing({ pct, size = 56, label, className }: { pct: number; size?: number; label?: string; className?: string }) {
  const v = Math.min(100, Math.max(0, pct));
  const r = 22, c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox="0 0 56 56" className={className} role="img" aria-label={`${label ?? "Progress"}: ${Math.round(v)}%`}>
      <circle cx={28} cy={28} r={r} fill="none" stroke="var(--secondary)" strokeWidth={5} />
      <circle cx={28} cy={28} r={r} fill="none" stroke="var(--primary)" strokeWidth={5} strokeDasharray={c} strokeDashoffset={c * (1 - v / 100)} strokeLinecap="round" transform="rotate(-90 28 28)" />
      <text x={28} y={32} textAnchor="middle" className="fill-foreground text-[11px] font-semibold tabular-nums">{Math.round(v)}%</text>
    </svg>
  );
}

/* 56. SegmentedProgressBar */
export function SegmentedProgressBar({ total, completed, className }: { total: number; completed: number; className?: string }) {
  return (
    <div className={cn("flex gap-1", className)} role="progressbar" aria-valuenow={completed} aria-valuemax={total}>
      {Array.from({ length: total }, (_, i) => <span key={i} className={cn("h-2 flex-1 rounded-full", i < completed ? "bg-primary" : "bg-secondary")} />)}
    </div>
  );
}

/* 57. TrackerBlocks */
export function TrackerBlocks({ days, className }: { days: { label: string; state: "ok" | "warn" | "down" | "none" }[]; className?: string }) {
  const map = { ok: "bg-success", warn: "bg-warning", down: "bg-destructive", none: "bg-secondary" };
  return <div className={cn("flex gap-[3px]", className)}>{days.map((d, i) => <span key={i} title={`${d.label}: ${d.state}`} className={cn("h-6 flex-1 rounded-[3px]", map[d.state])} />)}</div>;
}

/* 58. CategoryBar */
export function CategoryBar({ items, className }: { items: Datum[]; className?: string }) {
  const total = Math.max(1e-9, items.reduce((s, d) => s + d.value, 0));
  return <div className={cn("flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full", className)}>{items.map((d, i) => <span key={d.label} title={`${d.label}: ${d.value}`} style={{ width: `${(d.value / total) * 100}%`, background: d.color ?? `var(--chart-${(i % 6) + 1}, var(--primary))` }} />)}</div>;
}

/* 59. BarList */
export function BarList({ items, className }: { items: Datum[]; className?: string }) {
  const max = Math.max(1e-9, ...items.map((d) => d.value));
  return (
    <ul className={cn("space-y-1.5", className)}>
      {items.map((d) => (
        <li key={d.label} className="relative flex h-8 items-center justify-between overflow-hidden rounded-[6px] px-2.5 text-[length:var(--t-12)]">
          <span className="absolute inset-y-0 left-0 rounded-[6px] bg-primary/15" style={{ width: `${(d.value / max) * 100}%` }} />
          <span className="relative truncate text-foreground">{d.label}</span>
          <span className="relative font-medium tabular-nums text-foreground">{d.value}</span>
        </li>
      ))}
    </ul>
  );
}

/* 61. StatWithIcon */
export function StatWithIcon({ icon: Icon, label, value, className }: { icon: ComponentType<{ className?: string }>; label: string; value: string | number; className?: string }) {
  return <div className={cn("flex items-center gap-3", className)}><span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-secondary text-foreground"><Icon className="size-4" /></span><div><div className="text-[length:var(--t-11)] text-muted-foreground">{label}</div><div className="text-[15px] font-semibold tabular-nums text-foreground">{value}</div></div></div>;
}

/* 62. GoalCard */
export function GoalCard({ label, current, target, className }: { label: string; current: number; target: number; className?: string }) {
  const remaining = Math.max(0, target - current);
  return <MetricProgressCard label={`${label} · ${remaining} remaining`} current={current} target={target} className={className} />;
}

/* 63. BudgetVsSpendCard */
export function BudgetVsSpendCard({ spent, budget, currency = "$", className }: { spent: number; budget: number; currency?: string; className?: string }) {
  return <MetricProgressCard label="Budget vs spend" current={spent} target={budget} unit={` ${currency}`} className={className} />;
}

/* 64. QuotaMeter */
export function QuotaMeter({ label, used, limit, unit = "", className }: { label: string; used: number; limit: number; unit?: string; className?: string }) {
  return <MetricProgressCard label={label} current={used} target={limit} unit={unit} className={className} />;
}

/* 65. HealthScoreCard */
export function HealthScoreCard({ score, label = "Health score", className }: { score: number; label?: string; className?: string }) {
  const clamped = Math.round(Math.min(100, Math.max(0, score)));
  return <div className={cn("flex items-center gap-4 rounded-[12px] border border-border bg-card p-4", className)}><ProgressRing pct={clamped} label={label} /><div><div className="text-[length:var(--t-12)] font-medium text-muted-foreground">{label}</div><div className="text-[15px] font-semibold tabular-nums text-foreground">{clamped} / 100</div></div></div>;
}

/* 66. ScoreDots */
export function ScoreDots({ score, max = 5, className }: { score: number; max?: number; className?: string }) {
  return <div className={cn("flex items-center gap-1", className)} aria-label={`${score} of ${max}`}>{Array.from({ length: max }, (_, i) => <span key={i} className={cn("size-2 rounded-full", i < score ? "bg-primary" : "bg-secondary")} />)}</div>;
}

/* 67. AvatarStack */
export function AvatarStack({ names, max = 4, className }: { names: string[]; max?: number; className?: string }) {
  const shown = names.slice(0, max);
  const extra = Math.max(0, names.length - shown.length);
  return <div className={cn("flex -space-x-2", className)}>{shown.map((n, i) => <span key={`${n}-${i}`} title={n} className="grid size-7 place-items-center rounded-full border-2 border-card bg-secondary text-[11px] font-semibold text-foreground">{n.slice(0, 1).toUpperCase()}</span>)}{extra > 0 && <span className="grid size-7 place-items-center rounded-full border-2 border-card bg-muted text-[11px] font-medium tabular-nums text-foreground">+{extra}</span>}</div>;
}

/* 68. InteractiveLegend */
export function InteractiveLegend({ items, hidden, onToggle, className }: { items: { key: string; label: string; color: string }[]; hidden: ReadonlySet<string>; onToggle: (key: string) => void; className?: string }) {
  return <div className={cn("flex flex-wrap gap-2", className)}>{items.map((it) => { const off = hidden.has(it.key); return <button key={it.key} type="button" onClick={() => onToggle(it.key)} aria-pressed={!off} className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[length:var(--t-11)] font-medium transition-opacity", off ? "opacity-40" : "bg-secondary text-foreground")}><span className="size-2 rounded-full" style={{ background: it.color }} />{it.label}</button>; })}</div>;
}

/* 69. ChartTooltipCard */
export function ChartTooltipCard({ title, rows, className }: { title: string; rows: { label: string; value: string | number; color?: string }[]; className?: string }) {
  return <div className={cn("min-w-[160px] rounded-[10px] border border-border bg-popover p-2.5 text-[length:var(--t-12)] shadow-lg", className)}><div className="mb-1.5 font-medium text-foreground">{title}</div><div className="space-y-1">{rows.map((r) => <div key={r.label} className="flex items-center gap-2"><span className="size-2 rounded-full" style={{ background: r.color ?? "var(--primary)" }} /><span className="text-muted-foreground">{r.label}</span><span className="ml-auto tabular-nums text-foreground">{r.value}</span></div>)}</div></div>;
}

/* 70. EmptyChartState */
export function EmptyChartState({ message = "No activity recorded yet", action, className }: { message?: string; action?: ReactNode; className?: string }) {
  return <div className={cn("flex flex-col items-center justify-center gap-2 rounded-[12px] border border-dashed border-border p-8 text-center", className)}><p className="text-[length:var(--t-13)] text-muted-foreground">{message}</p>{action}</div>;
}
