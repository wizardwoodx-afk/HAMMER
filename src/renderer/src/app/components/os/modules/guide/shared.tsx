"use client";

/* ============================================================================
   GUIDE — Shared vocabulary
   ----------------------------------------------------------------------------
   The pieces the guide's four panels share: section headers with hint lines,
   minutes chips, progress rings for the milestone strip, callouts, and the
   cross-link button that jumps modules. Nothing here holds state.
   ========================================================================= */

import type { LucideIcon } from '@/components/ui/icons';
import { ArrowRight } from '@/components/ui/icons';
import { useSelfImpulse } from "@/lib/stores/os-store";
import type { ModuleId } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";

/* ——— section header — a label with a hint beside it ——— */

export function GuideHead({
  label,
  hint,
  className,
}: {
  label: string;
  hint?: string;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-baseline gap-x-2.5 gap-y-1", className)}>
      <h3 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">{label}</h3>
      {hint && (
        <p className="text-[length:var(--t-11)] text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}

/* ——— minutes — honest time estimates ——— */

export function MinutesChip({ minutes }: { minutes: number }) {
  return (
    <span
      title={`Hands-on time: about ${minutes} minute${minutes === 1 ? "" : "s"}`}
      className="inline-flex shrink-0 items-baseline gap-1 rounded-full border border-border bg-secondary/50 px-2 py-px font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground"
    >
      {minutes}m
    </span>
  );
}

/* ——— progress ring — the milestone strip's done count ——— */

export function ProgressRing({
  done,
  total,
  size = 28,
}: {
  done: number;
  total: number;
  size?: number;
}) {
  const pct = total > 0 ? done / total : 0;
  const stroke = 2.5;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <span
      role="img"
      aria-label={`${done} of ${total} milestones done`}
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-secondary" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          className="stroke-ring"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct)}
        />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center font-mono text-[length:var(--t-11)] font-semibold tabular-nums text-foreground">
        {done}/{total}
      </span>
    </span>
  );
}

/* ——— callout — a labeled aside with room for one honest sentence ——— */

export function Callout({
  icon: Icon,
  label,
  children,
  tone = "muted",
  className,
}: {
  icon: LucideIcon;
  label: string;
  children: React.ReactNode;
  tone?: "muted" | "primary" | "warn";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-xl border p-2.5",
        tone === "muted" && "border-border/70 bg-secondary/30",
        tone === "primary" && "border-ring/25 bg-ring/5",
        tone === "warn" && "border-warning/25 bg-warning/5",
        className,
      )}
    >
      <div className="flex items-center gap-1.5">
        <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
        <span
          className={cn(
            "text-[length:var(--t-11)] font-semibold ",
            tone === "warn" ? "text-warning" : "text-foreground/75",
          )}
        >
          {label}
        </span>
      </div>
      <div className="mt-1 text-[length:var(--t-12)] leading-relaxed text-foreground/75">{children}</div>
    </div>
  );
}

/* ——— cross-link — the button that jumps to a real module ——— */

export function ModuleJump({
  moduleId,
  label,
  className,
}: {
  moduleId: ModuleId;
  label?: string;
  className?: string;
}) {
  const setModule = useSelfImpulse((s) => s.setModule);
  return (
    <button
      type="button"
      onClick={() => setModule(moduleId)}
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-3 text-[length:var(--t-12)] font-medium text-muted-foreground transition duration-200 ease-out hover:border-foreground/25 hover:bg-accent/50 hover:text-foreground active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        className,
      )}
    >
      {label ?? "Open the module"}
      <ArrowRight className="size-3" strokeWidth={1.8} aria-hidden />
    </button>
  );
}
