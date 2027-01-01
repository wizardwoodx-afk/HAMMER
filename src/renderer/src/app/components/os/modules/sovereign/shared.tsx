"use client";

/* ============================================================================
   SOVEREIGN CONSOLES — shared pieces
   ----------------------------------------------------------------------------
   One vocabulary for the five sovereign-plane views (durable, a11y, finops,
   fleet, kernel): the query provider the subtree mounts for itself, the
   panel frame, chips, field labels, empty/error lines and the loading state.
   Everything speaks the app design system: Tailwind + the --t-* type
   scale, --shape-* radii and the semantic tokens (ring, success, warning,
   destructive).
   ========================================================================= */

import { PageTitle } from "@/components/os/primitives/page-title";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cn } from "@/lib/utils";

/* ——— the query provider: the sovereign subtree owns one client, created
       lazily per module instance and reused across panels. A failed read is
       surfaced by the panel itself, so retries stay at the default 0. ——— */

export function SovereignQueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false, staleTime: 5_000, refetchOnWindowFocus: false },
          mutations: { retry: false },
        },
      }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/* ——— page frame: the module's scroll body and header slot ——— */

export function SovereignPage({
  title,
  subtitle,
  meta,
  children,
}: {
  title: string;
  subtitle: ReactNode;
  meta?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="scrollbar-minimal h-full min-h-0 overflow-y-auto overscroll-contain">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 pb-16 pt-6 sm:px-6">
        <header className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
          <div className="min-w-0 flex-[1_1_16rem]">
            <PageTitle className="font-serif text-[1.625rem] font-medium leading-tight tracking-[-0.015em] text-foreground">{title}</PageTitle>
            <p className="mt-1 max-w-2xl text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
              {subtitle}
            </p>
            {meta && (
              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">{meta}</div>
            )}
          </div>
        </header>
        {children}
      </div>
    </div>
  );
}

/* ——— panel: one titled card on the page ——— */

export function Panel({
  icon: Icon,
  title,
  sub,
  actions,
  children,
  className,
}: {
  icon?: ComponentType<{ className?: string; strokeWidth?: number }>;
  title: string;
  sub?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("panel-surface flex flex-col gap-3 p-4", className)}>
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="flex items-center gap-1.5 text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
          {Icon && <Icon className="size-3.5 text-ring" strokeWidth={1.8} />}
          {title}
        </h2>
        <div className="flex items-center gap-2">
          {sub && (
            <span className="text-[length:var(--t-11)] text-muted-foreground">{sub}</span>
          )}
          {actions}
        </div>
      </header>
      {children}
    </section>
  );
}

/* ——— chips: the compact status tokens every view shares ——— */

export type ChipTone = "neutral" | "ring" | "success" | "warning" | "destructive";

const CHIP_TONES: Record<ChipTone, string> = {
  neutral: "border-border bg-secondary/60 text-muted-foreground",
  ring: "border-ring/30 bg-ring/10 text-ring",
  success: "border-success/30 bg-success/10 text-success",
  warning: "border-warning/35 bg-warning/10 text-warning",
  destructive: "border-destructive/30 bg-destructive/10 text-destructive",
};

export function Chip({
  tone = "neutral",
  children,
  title,
  className,
}: {
  tone?: ChipTone;
  children: ReactNode;
  title?: string;
  className?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-[20px] items-center gap-1 rounded-[var(--shape-chip)] border px-1.5 font-mono text-[length:var(--t-11)] whitespace-nowrap",
        CHIP_TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Map a verdict-ish string to a chip tone. */
export function toneFor(value: string): ChipTone {
  switch (value) {
    case "allow":
    case "approved":
    case "pass":
    case "clear":
    case "executed":
    case "done":
    case "active":
    case "running":
      return "success";
    case "ask":
    case "needs_review":
    case "tie":
    case "warning":
    case "tightened":
    case "medium":
      return "warning";
    case "block":
    case "rejected":
    case "fail":
    case "failed":
    case "error":
    case "critical":
    case "high":
    case "irreversible":
      return "destructive";
    case "loosened":
    case "info":
    case "low":
      return "ring";
    default:
      return "neutral";
  }
}

/* ——— the one clock: a shared heartbeat so relative times and lease
       countdowns tick without polling IPC. Non-reactive consumers that
       only need a timestamp can call Date.now() directly. ——— */

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/* ——— field: the micro label above every control ——— */

export function Field({
  label,
  htmlFor,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label htmlFor={htmlFor} className={cn("flex min-w-0 flex-col gap-1", className)}>
      <span className="text-[length:var(--t-11)] font-medium text-muted-foreground">
        {label}
      </span>
      {children}
    </label>
  );
}

/* ——— the standard control skins (match the Button/Input kit) ——— */

export const CONTROL_CLASS =
  "h-8 min-w-0 rounded-[var(--shape-control)] border border-input bg-transparent px-2.5 text-[length:var(--t-12)] text-foreground shadow-xs outline-none transition-[color,box-shadow,border-color] duration-150 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50";

export const SELECT_CLASS =
  "h-8 shrink-0 rounded-[var(--shape-control)] border border-border bg-background px-2 text-[length:var(--t-12)] text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

export const TEXTAREA_CLASS =
  "scrollbar-minimal min-h-16 w-full resize-y rounded-[var(--shape-control)] border border-input bg-transparent px-2.5 py-2 font-mono text-[length:var(--t-12)] leading-relaxed text-foreground shadow-xs outline-none transition-[color,box-shadow,border-color] duration-150 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

/* ——— lines: empty and error copy inside a panel ——— */

export function EmptyLine({ children }: { children: ReactNode }) {
  return (
    <p className="py-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
      {children}
    </p>
  );
}

export function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-[var(--shape-control)] border border-destructive/25 bg-destructive/8 px-2.5 py-1.5 text-[length:var(--t-12)] leading-relaxed text-destructive"
    >
      {children}
    </p>
  );
}

export function HintLine({ children }: { children: ReactNode }) {
  return (
    <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">{children}</p>
  );
}

/* ——— loading: one calm labelled status, no placeholder shape ——— */

export function PanelLoading({
  label,
}: {
  /** Retired: the skeleton body is gone. Kept so existing call sites compile. */
  lines?: number;
  label?: string;
}) {
  return (
    <div className="flex flex-col gap-2 py-1">
      <PageSkeleton kind="lines" label={label ?? "Loading"} />
    </div>
  );
}

/* ——— meter: the thin share bar used by lists and cards ——— */

export function ShareBar({
  value,
  tone = "ring",
  className,
  label,
}: {
  /** 0..1 */
  value: number;
  tone?: "ring" | "success" | "warning" | "destructive";
  className?: string;
  label?: string;
}) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  const fill = {
    ring: "bg-ring",
    success: "bg-success",
    warning: "bg-warning",
    destructive: "bg-destructive",
  }[tone];
  return (
    <span
      aria-label={label}
      role={label ? "progressbar" : undefined}
      aria-valuenow={label ? Math.round(pct) : undefined}
      aria-valuemin={label ? 0 : undefined}
      aria-valuemax={label ? 100 : undefined}
      className={cn("block h-1.5 min-w-16 overflow-hidden rounded-full bg-secondary", className)}
    >
      <span
        className={cn("block h-full w-full origin-left rounded-full transition-transform duration-300 ease-out", fill)}
        style={{ transform: `scaleX(${pct / 100})` }}
      />
    </span>
  );
}

/* ——— mono: the one code style for ids, digests, rule names ——— */

export function Mono({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <code
      title={title}
      className="truncate rounded-[4px] bg-secondary/70 px-1 py-0.5 font-mono text-[length:var(--t-11)] text-foreground/90"
    >
      {children}
    </code>
  );
}

/* ——— table skins: sticky micro header inside a scrolling frame ——— */

export function TableFrame({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "scrollbar-minimal overflow-auto rounded-[var(--shape-control)] border border-border/70",
        className,
      )}
    >
      <table className="w-full border-collapse text-[length:var(--t-12)]">{children}</table>
    </div>
  );
}

export function THead({ children }: { children: ReactNode }) {
  return (
    <thead className="sticky top-0 z-10 bg-card [&_tr]:border-b [&_tr]:border-border">
      {children}
    </thead>
  );
}

export function TH({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <th
      scope="col"
      className={cn(
        "px-2.5 py-1.5 text-left text-[length:var(--t-11)] font-medium text-muted-foreground",
        className,
      )}
    >
      {children}
    </th>
  );
}

export function TD({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLTableCellElement>): React.JSX.Element {
  return (
    <td className={cn("px-2.5 py-1.5 align-middle text-foreground/90", className)} {...props}>
      {children}
    </td>
  );
}

export function TRow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <tr className={cn("border-b border-border/60 last:border-0 hover:bg-accent/40", className)}>
      {children}
    </tr>
  );
}
