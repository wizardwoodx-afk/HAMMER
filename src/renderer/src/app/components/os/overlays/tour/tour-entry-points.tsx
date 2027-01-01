"use client";

import { useEffect, useState } from "react";
import { Check, Map } from '@/components/ui/icons';
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TOURS } from "./tour-data";
import { readCompletedTours } from "./tour-types";

/* ============================================================================
   SELFIMPULSE — Tour entry points
   ----------------------------------------------------------------------------
   The public surface of the tour system: the window event any part of the
   shell can dispatch to start a walk, a tiny hook for hearing it, and the
   Tours menu the shell mounts.

   The event — "selfimpulse:start-tour", the same selfimpulse:* family as the
   store's OS_EVENTS (focus-composer, open-search) — was chosen over a
   context because the overlay tree already speaks window events; one more
   CustomEvent is lighter than a provider threaded through the shell, and
   any surface can start a walk without prop drilling.

   Mount decision — TourMenuButton lives as a floating corner chip in the
   os-shell's overlay corner (bottom-right, just above the status line),
   because the top bar is a self-contained component that accepts no
   children: injecting into it would mean editing top-bar.tsx, and the
   least invasive seam is a fixed-position chip above the status line,
   under every overlay. The chip rides z-30 — present at a glance, never
   above a dialog.
   ========================================================================= */

/* ——— the event ——— */

export const TOUR_EVENT_NAME = "selfimpulse:start-tour";

/** Start a guided walk from anywhere — the Tours menu, the cheat sheet, a
    future top-bar button. Unknown ids are ignored by the launcher. */
export function startTour(id: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<string>(TOUR_EVENT_NAME, { detail: id }));
}

/** Hear walk requests while mounted — the launcher's side of the event. */
export function useTourEvent(onStart: (tourId: string) => void): void {
  useEffect(() => {
    const handler = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (typeof id === "string" && id.length > 0) onStart(id);
    };
    window.addEventListener(TOUR_EVENT_NAME, handler);
    return () => window.removeEventListener(TOUR_EVENT_NAME, handler);
  }, [onStart]);
}

/* ————————————————————————————————————————————————————————
   The Tours menu — the floating chip
   ———————————————————————————————————————————————————————— */

export function TourMenuButton({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<Set<string>>(new Set());

  /* completed walks are read fresh each time the menu opens — no mount-time
     snapshot to go stale, no store; localStorage is the tour system's
     single source of completion truth (selfimpulse.tours.done) */
  const onOpenChange = (next: boolean) => {
    if (next) setDone(readCompletedTours());
    setOpen(next);
  };

  return (
    <div className={className}>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Tours — guided walks of the workspace"
            className="h-8 gap-1.5 rounded-md border border-border bg-card px-2.5 text-[length:var(--t-12)] text-muted-foreground shadow-sm hover:text-foreground active:scale-[0.97]"
          >
            <Map className="size-3.5" strokeWidth={1.7} aria-hidden />
            Tours
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60 rounded-xl">
          <DropdownMenuLabel className="text-xs">
            Guided walks
            <span className="ml-1.5 font-normal text-muted-foreground">
              — the OS, shown around
            </span>
          </DropdownMenuLabel>
          {TOURS.map((tour) => (
            <DropdownMenuItem
              key={tour.id}
              onSelect={() => startTour(tour.id)}
              className="gap-2 rounded-lg text-xs"
            >
              <span className="min-w-0 truncate">{tour.name}</span>
              <span className="ml-auto flex shrink-0 items-center gap-1.5">
                <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                  {tour.steps.length} steps
                </span>
                {/* a finished walk wears its check — retakable, just done */}
                {done.has(tour.id) && (
                  <Check className="size-3.5 text-ring" strokeWidth={2.2} aria-label="Completed" />
                )}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
