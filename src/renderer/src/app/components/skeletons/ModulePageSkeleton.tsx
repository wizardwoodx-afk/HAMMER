"use client";

/* ============================================================================
   MODULE PAGE SKELETON — the generic module page, before its module arrives
   ----------------------------------------------------------------------------
   A page-level primitive that composes the existing bones into the shape
   almost every module page shares:

       header bar   mark · title + subtitle · two actions (fixed 56px)
       main column  toolbar (search · filter · switch) and list rows
       side panel   a 256px detail rail on wide viewports (hidden under lg)

   Every placeholder reserves its real box - header, rows and aside have
   fixed heights and every bone declares both axes - so the module swapping
   in never shifts the page. Bones are decorative (aria-hidden); the page
   region announces itself once through role="status" with `label`.

   Appearance follows the delayed-loading rule (use-delayed-loading): the
   skeleton waits 350ms before painting and holds 500ms minimum once shown,
   so a fast module load never flashes a ghost. `loading={false}` renders
   nothing at all - the skeleton is only meaningful while work is in flight.

   Motion is the calm bone breathe (opacity only), decided by ShimmerBone:
   under the app's Reduced motion mode every bone is a static fill.
   ========================================================================= */

import { cn } from "@/lib/utils";
import { ShimmerBone } from "./ShimmerBone";
import { useDelayedLoading } from "../loaders/use-delayed-loading";

export interface ModulePageSkeletonProps {
  /** Announced to assistive tech. Default "Loading module". */
  label?: string;
  /** List rows in the main column, clamped 1-12. Default 6. */
  rows?: number;
  /** Reserve the right-hand detail panel. Default true. */
  aside?: boolean;
  /** Still loading. Default true. */
  loading?: boolean;
  /** Wait before appearing, ms. Default 350. */
  delayMs?: number;
  /** Minimum time on screen once shown, ms. Default 500. */
  minVisibleMs?: number;
  className?: string;
}

export const MODULE_PAGE_ROW_MIN = 1;
export const MODULE_PAGE_ROW_MAX = 12;

function clampRows(rows: number): number {
  if (!Number.isFinite(rows)) return MODULE_PAGE_ROW_MIN;
  return Math.min(MODULE_PAGE_ROW_MAX, Math.max(MODULE_PAGE_ROW_MIN, Math.trunc(rows)));
}

/**
 * ModulePageSkeleton — header bar, list rows and a side panel in bones.
 *
 * ```tsx
 * <ModulePageSkeleton label="Loading Sessions" rows={8} />
 * ```
 */
export function ModulePageSkeleton({
  label = "Loading module",
  rows = 6,
  aside = true,
  loading = true,
  delayMs,
  minVisibleMs,
  className,
}: ModulePageSkeletonProps) {
  const visible = useDelayedLoading(loading, { delayMs, minVisibleMs });

  if (!visible) return null;

  const rowCount = clampRows(rows);

  return (
    <div
      role="status"
      aria-label={label}
      data-component="module-page-skeleton"
      className={cn("flex h-full min-h-0 flex-col overflow-hidden", className)}
    >
      {/* ——— header bar: mark · title + subtitle · actions ——— */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4">
        <ShimmerBone seed="module-page:header:mark" className="size-7 shrink-0" rounded="md" />
        <div className="min-w-0">
          <ShimmerBone seed="module-page:header:title" className="h-4 w-40 max-w-full" rounded="sm" />
          <ShimmerBone
            seed="module-page:header:subtitle"
            className="mt-1.5 h-2.5 w-24"
            rounded="sm"
            delay={0.04}
          />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <ShimmerBone seed="module-page:header:action" className="h-8 w-24" rounded="sm" delay={0.08} />
          <ShimmerBone seed="module-page:header:icon" className="size-8" rounded="full" delay={0.12} />
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* ——— main column: toolbar + rows + footer ——— */}
        <div className="flex min-w-0 flex-1 flex-col gap-4 p-4">
          <div className="flex shrink-0 items-center gap-2">
            <ShimmerBone seed="module-page:toolbar:search" className="h-8 w-56 max-w-full" rounded="sm" />
            <ShimmerBone seed="module-page:toolbar:filter" className="h-8 w-20" rounded="sm" delay={0.04} />
            <ShimmerBone
              seed="module-page:toolbar:switch"
              className="ml-auto h-8 w-16 shrink-0"
              rounded="sm"
              delay={0.08}
            />
          </div>

          <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-border">
            <div className="divide-y divide-border">
              {Array.from({ length: rowCount }, (_, i) => (
                <div
                  key={i}
                  data-slot="module-page-row"
                  className="flex h-14 items-center gap-3 px-3"
                >
                  <ShimmerBone
                    seed={`module-page:row:${i}:avatar`}
                    className="size-8 shrink-0"
                    rounded="full"
                    delay={i * 0.04}
                  />
                  <div className="min-w-0 flex-1 space-y-2">
                    <ShimmerBone
                      seed={`module-page:row:${i}:title`}
                      className="h-3 w-[62%]"
                      rounded="sm"
                      delay={i * 0.04 + 0.02}
                    />
                    <ShimmerBone
                      seed={`module-page:row:${i}:line`}
                      className="h-2.5 w-[38%]"
                      rounded="sm"
                      delay={i * 0.04 + 0.04}
                    />
                  </div>
                  <ShimmerBone
                    seed={`module-page:row:${i}:meta`}
                    className="h-2.5 w-12 shrink-0"
                    rounded="sm"
                    delay={i * 0.04 + 0.06}
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <ShimmerBone seed="module-page:footer:stat" className="h-2.5 w-28" rounded="sm" delay={0.1} />
            <ShimmerBone seed="module-page:footer:count" className="h-2.5 w-16" rounded="sm" delay={0.12} />
          </div>
        </div>

        {/* ——— side panel: detail rail on wide viewports only ——— */}
        {aside ? (
          <aside className="hidden w-64 shrink-0 border-l border-border p-4 lg:block">
            <ShimmerBone seed="module-page:aside:heading" className="h-3 w-28" rounded="sm" />
            <ShimmerBone
              seed="module-page:aside:preview"
              className="mt-3 h-28 w-full"
              rounded="lg"
              delay={0.04}
            />
            <div className="mt-4 space-y-2.5">
              <ShimmerBone seed="module-page:aside:field:0" className="h-2.5 w-full" rounded="sm" delay={0.06} />
              <ShimmerBone seed="module-page:aside:field:1" className="h-2.5 w-4/5" rounded="sm" delay={0.08} />
              <ShimmerBone seed="module-page:aside:field:2" className="h-2.5 w-3/5" rounded="sm" delay={0.1} />
            </div>
            <ShimmerBone
              seed="module-page:aside:action"
              className="mt-4 h-8 w-full"
              rounded="sm"
              delay={0.12}
            />
          </aside>
        ) : null}
      </div>
    </div>
  );
}
