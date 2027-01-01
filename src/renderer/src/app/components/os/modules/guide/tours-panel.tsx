"use client";

/* ============================================================================
   GUIDE — Tours panel
   ----------------------------------------------------------------------------
   The three module walk-throughs: numbered stops in reading order, each with
   where it is, what it does, and something to actually try. The "take me
   there" button jumps the OS to the tour's module — the tour stays put, so
   walking back and forth is free.
   ========================================================================= */

import { useState } from "react";
import { MapPin, MousePointerClick } from '@/components/ui/icons';
import type { GuideTour } from "@/lib/data/company/guide-content";
import { cn } from "@/lib/utils";
import { GuideHead, ModuleJump } from "./shared";

export interface ToursPanelProps {
  tours: GuideTour[];
}

export function ToursPanel({ tours }: ToursPanelProps) {
  const [openTourId, setOpenTourId] = useState(tours[0]?.id ?? "");
  const [stopIndex, setStopIndex] = useState(0);

  const tour = tours.find((t) => t.id === openTourId) ?? tours[0];
  if (!tour) return null;

  const stop = tour.stops[Math.min(stopIndex, tour.stops.length - 1)]!;

  const pickTour = (id: string) => {
    setOpenTourId(id);
    setStopIndex(0);
  };

  return (
    <div className="space-y-3">
      {/* ——— the tour picker ——— */}
      <div
        role="group"
        aria-label="Pick a tour"
        className="flex flex-wrap items-center gap-1.5"
      >
        {tours.map((t) => {
          const active = t.id === tour.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => pickTour(t.id)}
              aria-pressed={active}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] border px-3 text-[length:var(--t-12)] font-medium transition duration-200 ease-out",
                "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]",
                active
                  ? "border-ring/25 bg-ring/10 text-ring"
                  : "border-border bg-card text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              {t.moduleLabel}
              <span className="font-mono text-[length:var(--t-11)] tabular-nums opacity-70">
                {t.stops.length}
              </span>
            </button>
          );
        })}
      </div>

      {/* ——— the tour ——— */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
        {/* stops rail */}
        <ol
          aria-label={`${tour.title} stops`}
          className="w-full shrink-0 space-y-1 lg:w-60"
        >
          {tour.stops.map((s, i) => {
            const active = i === Math.min(stopIndex, tour.stops.length - 1);
            const done = i < stopIndex;
            return (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => setStopIndex(i)}
                  aria-current={active ? "step" : undefined}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-xl border px-2.5 py-2 text-left transition duration-200 ease-out",
                    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.98]",
                    active
                      ? "border-ring/25 bg-ring/10"
                      : "border-border bg-card hover:border-foreground/15 hover:bg-accent/50",
                  )}
                >
                  <span
                    className={cn(
                      "mt-px flex size-4.5 shrink-0 items-center justify-center rounded-full border font-mono text-[length:var(--t-11)] tabular-nums",
                      done
                        ? "border-success/40 bg-success/15 text-success"
                        : active
                          ? "border-ring/40 bg-ring/10 text-ring"
                          : "border-border bg-secondary/60 text-muted-foreground",
                    )}
                    aria-hidden
                  >
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className={cn(
                        "block truncate text-[length:var(--t-12)] font-medium",
                        active ? "text-foreground" : "text-foreground/85",
                      )}
                    >
                      {s.title}
                    </span>
                    <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
                      {s.where}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>

        {/* the stop */}
        <div className="min-w-0 flex-1 space-y-2.5">
          <div>
            <GuideHead
              label={tour.title}
              hint={`stop ${Math.min(stopIndex, tour.stops.length - 1) + 1} of ${tour.stops.length}`}
            />
            <p className="mt-1 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">{tour.intro}</p>
          </div>

          <article className="panel-surface rounded-xl p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/50 px-2 py-px text-[length:var(--t-11)] font-medium text-muted-foreground">
                <MapPin className="size-2.5" aria-hidden />
                {stop.where}
              </span>
            </div>
            <h4 className="mt-2 text-[length:var(--t-14)] font-semibold leading-snug text-foreground">
              {stop.title}
            </h4>
            <p className="mt-1.5 text-[length:var(--t-13)] leading-relaxed text-foreground/80">{stop.body}</p>

            <div className="mt-3 rounded-xl border border-ring/25 bg-ring/5 p-2.5">
              <p className="flex items-start gap-2 text-[length:var(--t-12)] leading-relaxed text-foreground/85">
                <MousePointerClick
                  className="mt-0.5 size-3.5 shrink-0 text-ring"
                  aria-hidden
                />
                <span>
                  <span className="font-semibold">Try this — </span>
                  {stop.tryThis}
                </span>
              </p>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/70 pt-3">
              <ModuleJump moduleId={tour.moduleId} label={`Open ${tour.moduleLabel}`} />
              <span className="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setStopIndex((i) => Math.max(i - 1, 0))}
                  disabled={stopIndex === 0}
                  aria-label="Previous stop"
                  className="inline-flex h-7 items-center rounded-[var(--shape-control)] border border-border bg-card px-3 text-[length:var(--t-12)] font-medium text-muted-foreground transition duration-200 ease-out hover:bg-accent/50 hover:text-foreground active:scale-[0.97] disabled:opacity-35 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                  Prev
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setStopIndex((i) => Math.min(i + 1, tour.stops.length - 1))
                  }
                  disabled={stopIndex >= tour.stops.length - 1}
                  aria-label="Next stop"
                  className="inline-flex h-7 items-center rounded-[var(--shape-control)] border border-border bg-card px-3 text-[length:var(--t-12)] font-medium text-muted-foreground transition duration-200 ease-out hover:bg-accent/50 hover:text-foreground active:scale-[0.97] disabled:opacity-35 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                  Next
                </button>
              </span>
            </div>
          </article>
        </div>
      </div>
    </div>
  );
}
