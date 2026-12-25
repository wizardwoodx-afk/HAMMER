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
import { HomeMark } from "./home-mark";
import { HomeComposer } from "./composer";
import { TodaySection } from "./today";
import { HomePresenceStrip } from "./presence-strip";
import { CompanyActivity } from "./company-activity";
import { HomeKpis } from "./kpis";
import { YearHeatmap } from "./year-heatmap";
import { WorkMap } from "./work-map";
import { cn } from "@/lib/utils";

/* ============================================================================
   SELFIMPULSE — Home
   ----------------------------------------------------------------------------
   One screen, two densities, no filler: the working surface opens straight
   away. Personal (chat): one quiet arrangement - the object (mark + wordmark)
   and the activity disclosure - over the docked composer. Workforce (cowork):
   the operational band - today's queues, the runtime pulse and the audit
   stream. The composer stays docked at the bottom in both.
   ========================================================================= */

export function HomeModule() {
  const mode = useSelfImpulse((s) => s.composerMode);
  const isCowork = mode === "cowork";
  const [activityOpen, setActivityOpen] = useState(false);

  /* Publish the dock's height so the bottom-right toast stack clears the
     composer and its send key. The session composer publishes its own
     --composer-height; this is the home half of the same contract, kept as a
     separate variable so the two can never race during a route hand-off
     (the toast host reads max() of both). */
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
        {/* pb: the scroll always ends above the dock and its veil - the last
            row dissolves behind the composer, never under it (personal keeps
            a shorter inset: its arrangement is centered, not a long scroll) */}
        {/* pt-0: workforce sections carry their own mt-8 - no orphan gap
            where the greeting used to stand */}
        <PageBody
          className={
            isCowork
              ? "max-w-5xl pt-0 pb-24"
              : "flex min-h-full max-w-3xl flex-col pt-0 pb-12"
          }
        >
          {isCowork ? (
            <>
              <TodaySection />
              <HomeKpis />
              <CompanyActivity />
              <WorkMap />
              <YearHeatmap />
            </>
          ) : (
            /* Personal home is ONE quiet arrangement in the open canvas: the
               object (mark + wordmark), the activity disclosure, then the
               composer that owns the screen. Auto margins center the group
               in whatever height the dock leaves, so the space above and
               below it is balanced canvas instead of a dead band between a
               floating watermark and a stranded section. The row cancels the
               page inset (-mx) so its card-wide lines sit exactly on the
               composer card's edges; px-4 inside puts the text on the
               composer's own text column. (The old "Needs you" waiting strip
               was removed at the owner's request - waiting items still live
               in the inbox.) */
            <div
              data-home-arrangement
              className="my-auto -mx-4 flex flex-col gap-5 sm:-mx-6"
            >
              {/* the object - SelfImpulse's quiet brand note: one lockup of
                  mark + wordmark, aria-hidden decoration at a readable muted
                  step, never a second focal point over the composer. */}
              <div
                data-home-brand
                aria-hidden
                className="flex select-none items-center justify-center px-4 text-muted-foreground/80"
              >
                <div className="flex flex-col items-center gap-7">
                  <HomeMark />
                  <span className="si-home-word si-headline font-serif text-[2.625rem] leading-none">
                    SelfImpulse
                  </span>
                </div>
              </div>
              {/* round ten: who is here — a quiet presence line under the
                  object, so first-run home answers "who exists" without
                  becoming a dashboard (personal mode stays one arrangement) */}
              <HomePresenceStrip />
              {/* the activity disclosure - a real 32px row on the same rail,
                  pulled up next to the dock instead of stranded mid-page */}
              <Collapsible open={activityOpen} onOpenChange={setActivityOpen}>
                <CollapsibleTrigger asChild>
                  <button
                    type="button"
                    className="flex h-8 w-full items-center gap-1.5 rounded-md px-4 text-[length:var(--t-12)] font-medium text-muted-foreground transition-[background-color,color] duration-150 ease-out hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  >
                    Year in activity
                    <ChevronDown
                      className={cn(
                        "size-3.5 shrink-0 transition-transform duration-200 ease-out",
                        !activityOpen && "-rotate-90",
                      )}
                      strokeWidth={1.8}
                      aria-hidden
                    />
                  </button>
                </CollapsibleTrigger>
                {/* no extra mount animation here: the heatmap card already
                    carries its own single entrance, and two nested cascades on
                    one disclosure is motion for motion's sake */}
                <CollapsibleContent>
                  <YearHeatmap className="mt-3" />
                </CollapsibleContent>
              </Collapsible>
            </div>
          )}
        </PageBody>
      </PageScroll>

      {/* ——— the dock: the composer, pinned to the bottom of the app. The
          module route owns the entrance, so the dock has none of its own
          (the old dock-in ran 620ms with an overshoot on every visit). ——— */}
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
