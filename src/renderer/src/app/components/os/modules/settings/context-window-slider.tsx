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

  return (
    <div className={cn("w-full min-w-0 max-w-44", className)}>
      <div className="flex h-4 items-baseline justify-between gap-2">
        <span className="shrink-0 whitespace-nowrap font-mono text-[length:var(--t-12)] tabular-nums text-foreground">
          {value === undefined ? "No cap" : format(value)}
        </span>
        <span className="truncate text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {reported > 0 ? `reports ${format(reported)}` : "not reported"}
        </span>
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
        style={{ accentColor: "var(--ring)" }}
        className={cn(
          "mt-1 block h-4 w-full cursor-pointer appearance-none bg-transparent",
          "disabled:cursor-not-allowed disabled:opacity-50",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
        )}
      />

      <div className="mt-0.5 flex justify-between" aria-hidden>
        {stops.map((stop) => (
          <span
            key={stop}
            className={cn(
              "font-mono text-[length:var(--t-11)] tabular-nums",
              stop === activeStop ? "text-foreground" : "text-muted-foreground",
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
