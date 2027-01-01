"use client";

import { CONTEXT_CAP_STOPS } from "@/lib/model-preferences";
import { cn } from "@/lib/utils";

/* ============================================================================
   SETTINGS · CONTEXT WINDOW SLIDER
   ----------------------------------------------------------------------------
   Three stops, one meaning: how much of a model's context window this
   workspace allows it to spend. 200K / 400K / 1M, with the model's own
   reported window printed beside the thumb so a cap is never mistaken for a
   fact. No cap (the top stop) means the workspace never limits the model.
   The row height never changes while dragging — the value line is a fixed
   height, the ticks sit under the track.
   ========================================================================= */

export interface ContextWindowSliderProps {
  /** the chosen cap in tokens; undefined = no cap */
  value: number | undefined;
  /** the window the provider reports, 0 when it reports nothing */
  reported: number;
  onChange: (tokens: number | null) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}

function format(tokens: number): string {
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  return `${Math.round(tokens / 1000)}K`;
}

export function ContextWindowSlider({
  value,
  reported,
  onChange,
  label,
  disabled,
  className,
}: ContextWindowSliderProps) {
  const stops = CONTEXT_CAP_STOPS;
  const index = value === undefined ? stops.length - 1 : Math.max(0, stops.indexOf(value as (typeof stops)[number]));
  const capped = value !== undefined && (reported <= 0 || value < reported);
  /* the top stop means "no cap", so it is the active mark when nothing is set */
  const activeStop = value ?? stops[stops.length - 1];

  const pct = stops.length > 1 ? (index / (stops.length - 1)) * 100 : 100;
  const tickCount = 24;

  return (
    <div className={cn("w-full min-w-0 max-w-52", className)}>
      <div className="flex h-4 items-baseline justify-between gap-2">
        <span className="shrink-0 whitespace-nowrap font-mono text-[length:var(--t-11)] tabular-nums text-foreground">
          {value === undefined ? "No cap" : format(value)}
        </span>
        <span className="truncate text-[length:var(--t-10)] tabular-nums text-muted-foreground">
          {reported > 0 ? `reports ${format(reported)}` : "not reported"}
        </span>
      </div>

      {/* Custom segmented bar track with accessible native range overlaid */}
      <div className="relative mt-1.5 h-5 w-full rounded-[5px] border border-border/70 bg-secondary/50 overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 origin-left bg-foreground/15 transition-transform duration-150 ease-out"
          style={{ transform: `scaleX(${Math.max(0.12, pct / 100)})` }}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-1 left-1.5 right-1.5"
        >
          <div
            className="relative h-full w-full transition-transform duration-150 ease-out"
            style={{ transform: `translateX(${pct}%)` }}
          >
            <span className="absolute inset-y-0 left-0 w-[3px] -translate-x-1/2 rounded-full bg-foreground/80" />
          </div>
        </div>
        <input
          type="range"
          min={0}
          max={stops.length - 1}
          step={1}
          value={index}
          disabled={disabled}
          aria-label={label}
          aria-valuetext={value === undefined ? "No cap" : `${format(value)} tokens`}
          onChange={(event) => {
            const next = stops[Number(event.target.value)];
            onChange(next === stops[stops.length - 1] ? null : next);
          }}
          className={cn(
            "absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0",
            "disabled:cursor-not-allowed",
          )}
        />
      </div>

      {/* Fine tick ruler matching the reference slider aesthetic */}
      <div className="mt-1 flex items-center justify-between px-0.5" aria-hidden>
        {Array.from({ length: tickCount }, (_, i) => (
          <span
            key={i}
            className={cn(
              "w-px bg-border",
              i === 0 || i === Math.floor(tickCount / 2) || i === tickCount - 1
                ? "h-2 bg-muted-foreground/60"
                : "h-1",
            )}
          />
        ))}
      </div>

      <div className="mt-0.5 flex justify-between" aria-hidden>
        {stops.map((stop) => (
          <span
            key={stop}
            className={cn(
              "font-mono text-[length:var(--t-10)] tabular-nums",
              stop === activeStop ? "font-medium text-foreground" : "text-muted-foreground",
            )}
          >
            {format(stop)}
          </span>
        ))}
      </div>

      <p className="sr-only">
        {capped
          ? `Capped below the reported ${format(reported)} window.`
          : value === undefined
            ? "The workspace does not limit this model's context."
            : ""}
      </p>
    </div>
  );
}
