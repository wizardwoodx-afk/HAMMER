"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "@/components/ui/icons";
import { useSelfImpulse } from "@/lib/stores/os-store";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { PageBody, PageScroll } from "@/components/os/primitives";
import { LiveMatrix } from "./live-matrix";
import { HomeComposer } from "./composer";
import { TodaySection } from "./today";
import { CompanyActivity } from "./company-activity";
import { HomeKpis } from "./kpis";
import { YearHeatmap } from "./year-heatmap";
import { WorkMap } from "./work-map";
import { cn } from "@/lib/utils";

/* ============================================================================
   SELFIMPULSE — Home (Clean Canvas + Bottom-Docked Composer)
   ----------------------------------------------------------------------------
   Calm, uncluttered opening screen:
     - Quiet interactive 3x3 Live Matrix driven by real backend state
     - Single clean wordmark + honest agent status sentence
     - Aligned "Year in activity" disclosure
     - Composer pinned cleanly to the bottom dock
   WorkSpace mode surfaces operational queues/KPIs inside the scroll pane.
   ========================================================================= */

export function HomeModule() {
  const mode = useSelfImpulse((s) => s.composerMode);
  const isWork = mode === "cowork";
  const [activityOpen, setActivityOpen] = useState(false);

  const dockRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    const root = document.documentElement;
    const publish = () => {
      root.style.setProperty(
        "--home-composer-height",
        `${Math.ceil(el.getBoundingClientRect().height)}px`,
      );
    };
    publish();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      root.style.removeProperty("--home-composer-height");
    };
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageScroll className="min-h-0 flex-1">
        <PageBody
          className={
            isWork
              ? "max-w-5xl pt-0 pb-24"
              : "flex min-h-full max-w-3xl flex-col pt-0 pb-12"
          }
        >
          {isWork ? (
            <>
              <TodaySection />
              <HomeKpis />
              <CompanyActivity />
              <WorkMap />
              <YearHeatmap className="mt-3" />
            </>
          ) : (
            <div className="si-drafting-stage mx-auto w-full max-w-xl px-6 py-10 my-auto flex flex-col gap-6">
              <span className="si-drafting-mark left-0 top-0" aria-hidden />
              <span className="si-drafting-mark right-0 top-0" aria-hidden />
              <span className="si-drafting-mark bottom-0 left-0" aria-hidden />
              <span className="si-drafting-mark bottom-0 right-0" aria-hidden />
              <LiveMatrix />
              <Collapsible open={activityOpen} onOpenChange={setActivityOpen}>
                <div className="mx-auto flex w-full max-w-sm items-center gap-3">
                  <span className="h-px flex-1 bg-border" aria-hidden />
                  <CollapsibleTrigger asChild>
                    <button
                      type="button"
                      className="si-telemetry inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] px-2.5 text-[length:var(--t-11)] font-medium tracking-[0.02em] text-muted-foreground transition-[background-color,color] duration-150 ease-out hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Year in activity
                      <ChevronDown
                        className={cn(
                          "size-3 shrink-0 transition-transform duration-200 ease-out",
                          !activityOpen && "-rotate-90",
                        )}
                        strokeWidth={1.8}
                        aria-hidden
                      />
                    </button>
                  </CollapsibleTrigger>
                  <span className="h-px flex-1 bg-border" aria-hidden />
                </div>
                <CollapsibleContent>
                  <YearHeatmap className="mt-3" />
                </CollapsibleContent>
              </Collapsible>
            </div>
          )}
        </PageBody>
      </PageScroll>

      {/* Bottom-docked composer */}
      <footer
        ref={dockRef}
        aria-label="Composer dock"
        className="relative shrink-0 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1 sm:px-6 sm:pb-4"
      >
        <div className="dock-veil" aria-hidden />
        <div className="mx-auto w-full max-w-3xl">
          <HomeComposer />
        </div>
      </footer>
    </div>
  );
}

export default HomeModule;
