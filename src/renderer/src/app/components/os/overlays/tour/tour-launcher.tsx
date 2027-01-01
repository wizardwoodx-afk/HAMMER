"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { useSelfImpulse, type AnalyticsTab } from "@/lib/stores/os-store";
import type { ModuleId } from "@/lib/types/selfimpulse";
import { findTour, STEP_TAB_ROUTES } from "./tour-data";
import { TourSpotlight } from "./tour-spotlight";
import { markTourCompleted, type Tour } from "./tour-types";
import { useTourEvent } from "./tour-entry-points";

/* ============================================================================
   SELFIMPULSE — Tour launcher
   ----------------------------------------------------------------------------
   The state machine behind the guided walks: it holds the active tour and
   step index in local state, starts them from the "selfimpulse:start-tour"
   window event (the same event family the store's OS_EVENTS speak — see
   tour-entry-points for the dispatchers), and routes the workspace ahead of
   the spotlight.

   Routing contract — before a step shows, its module is routed once, plus
   the analytics tab its target lives on when the data carries a routing
   addendum (STEP_TAB_ROUTES). The module outlet then dwells on the target
   module's mirror skeleton for ~260ms before the real surface mounts; rather
   than blocking the step on a timer here, the spotlight measures the target
   on a fixed retry schedule that spans that dwell (see tour-spotlight) and
   computes the rect with a setTimeout + recompute — the lighter seam, and
   same-module steps never wait for a dwell they don't have.

   Ending — a finished tour (the Finish button, or the right arrow on the
   last step) is recorded in localStorage ("selfimpulse.tours.done") and never
   auto-restarts; a skipped tour is not a finished one and stays available.
   The walk is a detour, so when it ends — finished or skipped — the module
   (and, if the walk moved it, the analytics tab) returns to where the
   operator was standing when it began.
   ========================================================================= */

export function TourLauncher() {
  const [activeTour, setActiveTour] = useState<Tour | null>(null);
  const [index, setIndex] = useState(0);

  /* mirrors of state for the event-time callbacks — refs, so the callbacks
     stay stable and the window listeners never re-attach mid-walk */
  const activeRef = useRef<Tour | null>(null);
  const restoreRef = useRef<{ module: ModuleId; tab: AnalyticsTab } | null>(null);

  useEffect(() => {
    activeRef.current = activeTour;
  }, [activeTour]);

  /* ——— start: one walk at a time — unknown ids are ignored, never a crash ——— */
  const start = useCallback((id: string) => {
    if (activeRef.current) return; /* a walk is already on stage */
    const tour = findTour(id);
    if (!tour) return;
    const os = useSelfImpulse.getState();
    /* where the operator was standing — the walk returns them here at the end */
    restoreRef.current = { module: os.activeModule, tab: os.analyticsTab };
    setIndex(0);
    setActiveTour(tour);
  }, []);

  /* the shell (or any surface) may dispatch "selfimpulse:start-tour" */
  useTourEvent(start);

  /* ——— routing: run the workspace ahead of the spotlight, once per step ——— */
  useEffect(() => {
    if (!activeTour) return;
    const step = activeTour.steps[index];
    if (!step) return;
    const os = useSelfImpulse.getState();
    /* the analytics walk's tethered steps live on specific tabs — the data's
       STEP_TAB_ROUTES addendum decides; other modules keep their own tabs */
    const tab = step.module === "analytics" ? STEP_TAB_ROUTES[step.id] : undefined;
    if (tab) os.setAnalyticsTab(tab);
    /* setModule no-ops on the same module, so this is exactly one route */
    if (step.module) os.setModule(step.module);
  }, [activeTour, index]);

  /* ——— walking ——— */
  const next = useCallback(() => {
    const total = activeRef.current?.steps.length ?? 1;
    setIndex((i) => Math.min(i + 1, total - 1));
  }, []);

  const back = useCallback(() => {
    setIndex((i) => Math.max(i - 1, 0));
  }, []);

  /* ——— ending: record, restore, clear — finished walks never auto-restart ——— */
  const end = useCallback((completed: boolean) => {
    const tour = activeRef.current;
    if (tour && completed) markTourCompleted(tour.id);
    const restore = restoreRef.current;
    restoreRef.current = null;
    if (restore) {
      const os = useSelfImpulse.getState();
      if (os.analyticsTab !== restore.tab) os.setAnalyticsTab(restore.tab);
      if (os.activeModule !== restore.module) os.setModule(restore.module);
    }
    setActiveTour(null);
    setIndex(0);
  }, []);

  return (
    <AnimatePresence>
      {activeTour && (
        <TourSpotlight
          key={activeTour.id}
          tour={activeTour}
          index={index}
          onBack={back}
          onNext={next}
          onFinish={() => end(true)}
          onSkip={() => end(false)}
        />
      )}
    </AnimatePresence>
  );
}
