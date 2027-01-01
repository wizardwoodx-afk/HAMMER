"use client";

/* ============================================================================
   CATALOG · E. Layout, Navigation, Panels (131–150)
   ========================================================================= */

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/* 131. FloatingSidebarPanel */
export function FloatingSidebarPanel({ children, className }: { children: ReactNode; className?: string }) {
  return <aside className={cn("flex h-full w-64 shrink-0 flex-col rounded-[16px] border border-border bg-sidebar p-2 shadow-sm", className)}>{children}</aside>;
}
/* 132. CollapsibleSidebar */
export function CollapsibleSidebar({ collapsed, children, className }: { collapsed: boolean; children: ReactNode; className?: string }) {
  return <aside className={cn("flex h-full shrink-0 flex-col border-r border-border bg-sidebar transition-[transform,opacity] duration-150", collapsed ? "w-12" : "w-64", className)}>{children}</aside>;
}
/* 133. IconRail */
export function IconRail({ children, className }: { children: ReactNode; className?: string }) {
  return <nav className={cn("flex h-full w-12 shrink-0 flex-col items-center gap-1.5 border-r border-border bg-sidebar py-3", className)}>{children}</nav>;
}
/* 134. TopBarFrame */
export function TopBarFrame({ left, right, className }: { left?: ReactNode; right?: ReactNode; className?: string }) {
  return <header className={cn("flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border px-4", className)}><div className="flex min-w-0 items-center gap-2">{left}</div><div className="flex items-center gap-2">{right}</div></header>;
}
/* 135. BreadcrumbTrail */
export function BreadcrumbTrail({ items, className }: { items: { label: string; onClick?: () => void }[]; className?: string }) {
  return <nav aria-label="Breadcrumb" className={cn("flex items-center gap-1.5 text-[length:var(--t-12)] text-muted-foreground", className)}>{items.map((it, i) => <span key={it.label} className="inline-flex items-center gap-1.5">{i > 0 && <span aria-hidden>/</span>}{it.onClick ? <button type="button" onClick={it.onClick} className="hover:text-foreground">{it.label}</button> : <span className="font-medium text-foreground">{it.label}</span>}</span>)}</nav>;
}
/* 136. UnderlineTabs */
export function UnderlineTabs({ tabs, activeId, onChange, className }: { tabs: { id: string; label: string }[]; activeId: string; onChange: (id: string) => void; className?: string }) {
  return <div role="tablist" className={cn("flex gap-4 border-b border-border", className)}>{tabs.map((t) => <button key={t.id} type="button" role="tab" aria-selected={t.id === activeId} onClick={() => onChange(t.id)} className={cn("-mb-px border-b-2 pb-2 text-[length:var(--t-12)] font-medium transition-colors", t.id === activeId ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>{t.label}</button>)}</div>;
}
/* 137. PillSegmentedTabs */
export function PillSegmentedTabs({ tabs, activeId, onChange, className }: { tabs: { id: string; label: string }[]; activeId: string; onChange: (id: string) => void; className?: string }) {
  return <div role="tablist" className={cn("inline-flex rounded-[9px] bg-secondary p-0.5", className)}>{tabs.map((t) => <button key={t.id} type="button" role="tab" aria-selected={t.id === activeId} onClick={() => onChange(t.id)} className={cn("rounded-[7px] px-3 py-1 text-[length:var(--t-12)] font-medium", t.id === activeId ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>{t.label}</button>)}</div>;
}
/* 138. ResizableSplitPanel */
export function ResizableSplitPanel({ left, right, initialPct = 60, className }: { left: ReactNode; right: ReactNode; initialPct?: number; className?: string }) {
  const [pct, setPct] = useState(initialPct);
  return <div className={cn("flex h-full min-h-0 w-full", className)}><div style={{ width: `${pct}%` }} className="min-w-0">{left}</div><button type="button" aria-label="Resize split panel" onKeyDown={(e) => { if (e.key === "ArrowLeft") setPct((p) => Math.max(25, p - 5)); if (e.key === "ArrowRight") setPct((p) => Math.min(80, p + 5)); }} className="w-1 shrink-0 cursor-col-resize bg-border hover:bg-primary/60" /><div className="min-w-0 flex-1">{right}</div></div>;
}
/* 139. InspectorPanelFrame */
export function InspectorPanelFrame({ title, onClose, children, className }: { title: string; onClose?: () => void; children: ReactNode; className?: string }) {
  return <aside className={cn("flex h-full w-80 shrink-0 flex-col border-l border-border bg-card", className)}><div className="flex h-10 items-center justify-between border-b border-border px-3 text-[length:var(--t-12)] font-semibold text-foreground"><span>{title}</span>{onClose && <button type="button" aria-label="Close panel" onClick={onClose} className="text-muted-foreground hover:text-foreground">×</button>}</div><div className="min-h-0 flex-1 overflow-y-auto p-3">{children}</div></aside>;
}
/* 140. BottomConsolePanel */
export function BottomConsolePanel({ title = "Console", open, children, className }: { title?: string; open: boolean; children: ReactNode; className?: string }) {
  if (!open) return null;
  return <section className={cn("h-48 shrink-0 overflow-hidden border-t border-border bg-card", className)}><div className="border-b border-border px-3 py-1.5 text-[11px] font-medium text-muted-foreground">{title}</div><div className="h-[calc(100%-29px)] overflow-auto p-3 font-mono text-[11.5px]">{children}</div></section>;
}
/* 141. PageHeader */
export function PageHeader({ title, subtitle, action, className }: { title: string; subtitle?: string; action?: ReactNode; className?: string }) {
  return <div className={cn("flex flex-wrap items-start justify-between gap-3 pb-4", className)}><div><h1 className="text-[28px] font-semibold leading-[1.15] tracking-[-0.03em] text-foreground">{title}</h1>{subtitle && <p className="mt-1 text-[length:var(--t-13)] text-muted-foreground">{subtitle}</p>}</div>{action}</div>;
}
/* 142. SectionHeader */
export function SectionHeader({ title, action, className }: { title: string; action?: ReactNode; className?: string }) {
  return <div className={cn("flex items-center justify-between gap-2 pb-2", className)}><h2 className="text-[length:var(--t-13)] font-semibold text-foreground">{title}</h2>{action}</div>;
}
/* 143. CardGrid, 144. MasonryGrid, 145. BentoGrid */
export function CardGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3", className)}>{children}</div>;
}
export function MasonryGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("columns-1 gap-3 sm:columns-2 lg:columns-3 [&>*]:mb-3 [&>*]:break-inside-avoid", className)}>{children}</div>;
}
export function BentoGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("grid grid-cols-1 gap-3 md:grid-cols-6", className)}>{children}</div>;
}
/* 146. StepperBar */
export function StepperBar({ steps, activeIndex, className }: { steps: string[]; activeIndex: number; className?: string }) {
  return <ol className={cn("flex items-center gap-2 text-[length:var(--t-12)]", className)}>{steps.map((s, i) => <li key={s} className="flex items-center gap-2"><span className={cn("grid size-5 place-items-center rounded-full text-[11px] font-semibold tabular-nums", i <= activeIndex ? "bg-primary text-primary-foreground" : "bg-secondary text-muted-foreground")}>{i + 1}</span><span className={i === activeIndex ? "font-medium text-foreground" : "text-muted-foreground"}>{s}</span></li>)}</ol>;
}
/* 147. HoverFlyoutMenu */
export function HoverFlyoutMenu({ trigger, children, className }: { trigger: ReactNode; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  return <div className={cn("relative inline-block", className)} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>{trigger}{open && <div className="absolute right-0 top-full z-40 mt-1 min-w-[180px] rounded-[12px] border border-border bg-popover p-1.5 shadow-xl">{children}</div>}</div>;
}
/* 148. WorkspaceSwitcher, 149. ThemeSwitcherPill, 150. KbdShortcutHint */
export function WorkspaceSwitcher({ options, value, onChange, className }: { options: { id: string; label: string }[]; value: string; onChange: (id: string) => void; className?: string }) {
  return <select aria-label="Switch workspace" value={value} onChange={(e) => onChange(e.target.value)} className={cn("h-8 rounded-[8px] border border-border bg-card px-2 text-[length:var(--t-12)] font-medium text-foreground", className)}>{options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>;
}
export function ThemeSwitcherPill({ value, onChange, className }: { value: "light" | "dark" | "system"; onChange: (v: "light" | "dark" | "system") => void; className?: string }) {
  return <PillSegmentedTabs activeId={value} onChange={(id) => onChange(id as "light" | "dark" | "system")} tabs={[{ id: "light", label: "Light" }, { id: "dark", label: "Dark" }, { id: "system", label: "System" }]} className={className} />;
}
export function KbdShortcutHint({ keys, className }: { keys: string; className?: string }) {
  return <kbd className={cn("inline-flex h-5 items-center rounded-[5px] border border-border bg-secondary px-1.5 font-mono text-[10.5px] font-medium text-muted-foreground", className)}>{keys}</kbd>;
}
