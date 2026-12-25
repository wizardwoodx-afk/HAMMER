"use client";

import { useState } from "react";
import { RollingNumber } from "@/components/loaders/rolling-number";
import { ChevronRight, Gauge } from "@/components/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { formatPercent, formatTokens } from "../format";
import { SiTokenMeter } from "../../selfimpulse-ui-adapter/token-meter";

/* ============================================================================
   AGENT UI · context meter
   ----------------------------------------------------------------------------
   How full the context window is, in one quiet chip: a gauge, a hairline bar
   and the percent. The chip is the disclosure - opening it shows the real
   used/capacity pair, what is left, a provider cache share only when one was
   reported, and the named contributors the caller passes.
   No reading means no number: the chip says "Context unknown" and, when the
   caller knows why, carries the reason as its hint. The bar is drawn with a
   transform (never an animated width) and drops the transition under reduced
   motion.
   ========================================================================= */

export type ContextLevel = "calm" | "high" | "critical";

/** 85% is high, 100% is critical - the same law the pressure banner speaks. */
export function contextLevel(percent: number): ContextLevel {
  if (!Number.isFinite(percent)) return "calm";
  if (percent >= 100) return "critical";
  if (percent >= 85) return "high";
  return "calm";
}

export interface ContextMeterCategory {
  id: string;
  label: string;
  tokens: number;
  /** share of the total, whole percent; derived when omitted */
  percent?: number;
}

export interface ContextMeterProps {
  /** estimated tokens in context; null/undefined when no reading exists */
  used?: number | null;
  /** the context budget in tokens; null/undefined when unknown */
  capacity?: number | null;
  /** whole percent from the source; derived from used/capacity when omitted */
  percent?: number;
  /** provider-reported cache hit share - only when a real source has one */
  cacheHitPercent?: number | null;
  /** named contributors, largest first */
  categories?: ContextMeterCategory[];
  /** why there is no reading - the unknown chip's hint */
  unknownReason?: string;
  /** provenance sentence for the numbers, e.g. how they were measured */
  note?: string;
  /** opens the full account of what fills the window */
  onOpenDetails?: () => void;
  className?: string;
}

const FILL: Record<ContextLevel, string> = {
  calm: "bg-ring/80",
  high: "bg-warning/80",
  critical: "bg-destructive/80",
};

const GLYPH: Record<ContextLevel, string> = {
  calm: "text-muted-foreground",
  high: "text-warning",
  critical: "text-destructive",
};

function hasReading(
  used: number | null | undefined,
  capacity: number | null | undefined,
): used is number {
  return (
    typeof used === "number" &&
    Number.isFinite(used) &&
    typeof capacity === "number" &&
    Number.isFinite(capacity) &&
    capacity > 0
  );
}

export function ContextMeter({
  used,
  capacity,
  percent,
  cacheHitPercent,
  categories,
  unknownReason,
  note,
  onOpenDetails,
  className,
}: ContextMeterProps) {
  const [open, setOpen] = useState(false);
  // `hasReading` is a predicate on `used` only, so `capacity` is re-checked
  // for the type system even though the predicate already proved it finite.
  if (!hasReading(used, capacity) || typeof capacity !== "number") {
    return (
      <span
        data-state="unknown"
        title={unknownReason}
        className={cn(
          "flex h-7 min-w-0 items-center gap-1.5 rounded-full border border-dashed border-border/70 px-2",
          "text-[length:var(--t-11)] text-muted-foreground",
          className,
        )}
      >
        <Gauge className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
        <span className="truncate">No reading yet</span>
        {unknownReason && <span className="sr-only">: {unknownReason}</span>}
      </span>
    );
  }

  const safeUsed = Math.max(0, used);
  const reading =
    typeof percent === "number" && Number.isFinite(percent)
      ? percent
      : Math.round((safeUsed / capacity) * 100);
  const level = contextLevel(reading);
  const share = Math.min(1, Math.max(0, reading / 100));
  const left = Math.max(0, capacity - safeUsed);

  const rows = (categories ?? [])
    .filter((category) => category.tokens > 0)
    .map((category) => ({ ...category, percent: category.percent ?? (safeUsed > 0 ? (category.tokens / safeUsed) * 100 : 0) }));
  const largest = rows.reduce((max, row) => Math.max(max, row.tokens), 0);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Context: ${formatTokens(safeUsed)} of ${formatTokens(capacity)} tokens used, ${formatPercent(reading)}`}
          className={cn(
            "flex h-7 min-w-0 items-center gap-1.5 rounded-full border border-border/60 bg-secondary/40 px-2",
            "text-[length:var(--t-11)] text-muted-foreground",
            "transition-[background-color,border-color,color,transform] duration-150 ease-out",
            "hover:border-border hover:bg-secondary hover:text-foreground active:scale-[0.97]",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            "motion-reduce:transition-none",
            className,
          )}
        >
          <Gauge className={cn("size-3.5 shrink-0", GLYPH[level])} strokeWidth={1.8} aria-hidden />
          <span aria-hidden className="relative block h-1 w-8 overflow-hidden rounded-full bg-secondary/90">
            <span
              className={cn(
                "absolute inset-0 origin-left rounded-full transition-transform duration-300 ease-out motion-reduce:transition-none",
                FILL[level],
              )}
              style={{ transform: `scaleX(${share})` }}
            />
          </span>
          <span aria-hidden className="inline-flex tabular-nums text-foreground/90">
            <RollingNumber value={reading} />%
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        aria-label="Context details"
        className="w-64 p-3 motion-reduce:animate-none"
      >
        <div className="flex flex-col gap-2.5">
          <header className="flex items-baseline justify-between gap-2">
            <span className="text-[length:var(--t-11)] font-medium text-muted-foreground">
              Context
            </span>
            <span className="font-mono text-[length:var(--t-12)] font-semibold tabular-nums text-foreground">
              {formatPercent(reading)}
            </span>
          </header>

          <div aria-hidden className="relative h-1.5 overflow-hidden rounded-full bg-secondary">
            <span
              className={cn("absolute inset-0 origin-left rounded-full", FILL[level])}
              style={{ transform: `scaleX(${share})` }}
            />
          </div>

          <SiTokenMeter used={safeUsed} total={capacity} label="context window" />

          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-[length:var(--t-11)]">
            <dt className="text-muted-foreground">Used</dt>
            <dd className="text-right font-mono tabular-nums text-foreground">{formatTokens(safeUsed)}</dd>
            <dt className="text-muted-foreground">Window</dt>
            <dd className="text-right font-mono tabular-nums text-foreground">{formatTokens(capacity)}</dd>
            <dt className="text-muted-foreground">Left</dt>
            <dd className="text-right font-mono tabular-nums text-foreground">{formatTokens(left)}</dd>
            {typeof cacheHitPercent === "number" && Number.isFinite(cacheHitPercent) && (
              <>
                <dt className="text-muted-foreground">Cache hit</dt>
                <dd className="text-right font-mono tabular-nums text-foreground">
                  {formatPercent(cacheHitPercent)}
                </dd>
              </>
            )}
          </dl>

          {rows.length > 0 && (
            <ul aria-label="Context contributors" className="flex flex-col gap-1">
              {rows.map((row) => (
                <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5">
                  <span className="truncate text-[length:var(--t-11)] text-foreground/85">{row.label}</span>
                  <span className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {formatTokens(row.tokens)} · {formatPercent(row.percent)}
                  </span>
                  <span aria-hidden className="col-span-2 h-0.5 overflow-hidden rounded-full bg-secondary/70">
                    <span
                      className="block h-full origin-left rounded-full bg-ring/60"
                      style={{ transform: `scaleX(${largest > 0 ? Math.max(0.02, row.tokens / largest) : 0})` }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          )}

          {onOpenDetails && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenDetails();
              }}
              className="-mx-1 -mb-1 flex h-8 items-center justify-between rounded-[var(--shape-control)] px-2 text-[length:var(--t-12)] font-medium text-foreground outline-none transition-colors duration-150 hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              See what fills it
              <ChevronRight className="size-3.5 text-muted-foreground" strokeWidth={1.8} aria-hidden />
            </button>
          )}

          {note && (
            <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">{note}</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
