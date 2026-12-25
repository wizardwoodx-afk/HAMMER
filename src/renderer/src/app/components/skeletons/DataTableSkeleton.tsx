"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { StreamText, boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — DataTable skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors a serious data grid: a toolbar (search being typed + filter chips
   blinking), a header row of column labels washing in tide, eight data rows
   each speaking its own dialect of motion (deterministically mixed so no
   two rows march in lockstep), zebra striping, and a pagination footer with
   a breathing count. The first cell of every row carries the wind — a sheaf
   ripple that walks down the table like a breeze through wheat.
   ========================================================================= */

export interface DataTableSkeletonProps {
  className?: string;
  /** how many data rows (default 8, max 16) */
  rows?: number;
  /** column widths as flex-grow weights (default 5 column ledger) */
  columns?: readonly number[];
}

const ROW_DIALECTS: readonly ShimmerBoneVariant[] = [
  "wave",
  "tide",
  "sheen",
  "signal",
] as const;

export function DataTableSkeleton({
  className,
  rows = 8,
  columns = [3, 5, 2, 2, 3],
}: DataTableSkeletonProps) {
  const rowCount = Math.max(1, Math.min(rows, 16));

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card/45 shadow-[var(--shadow-tint)]",
        className
      )}
      role="status"
      aria-label="Loading table"
    >
      {/* ——— toolbar — a query still being typed + blinking filter chips ——— */}
      <div className="flex items-center gap-3 border-b border-border px-4 py-3">
        <StreamText
          seed={boneSeed("table", "toolbar:search", 0)}
          className="h-7 w-56 max-w-full rounded-[6px]"
        />
        <div className="ml-auto flex items-center gap-2">
          {[0, 1].map((i) => (
            <ShimmerBone
              key={i}
              variant="blink"
              seed={boneSeed("table", "toolbar:chip", i)}
              className="h-7 w-16 rounded-full"
              rounded="full"
            />
          ))}
        </div>
      </div>

      {/* ——— header row — column labels washing in tide ——— */}
      <div className="flex items-center gap-3 border-b border-border bg-secondary/40 px-4 py-2.5">
        {columns.map((weight, i) => (
          <ShimmerBone
            key={i}
            variant="tide"
            seed={boneSeed("table", "header:col", i)}
            className="h-2"
            rounded="sm"
            style={{ flexGrow: weight }}
          />
        ))}
      </div>

      {/* ——— rows — each speaking its own dialect, the wind walking down ——— */}
      <div className="min-w-0 flex-1">
        {Array.from({ length: rowCount }, (_, r) => {
          const rowSeed = boneSeed("table", "row", r);
          const dialect = pickVariant(rowSeed, ROW_DIALECTS);
          return (
            <div
              key={r}
              className={cn(
                "bone-sheaf flex items-center gap-3 px-4 py-3",
                r !== rowCount - 1 && "border-b border-border/60",
                r % 2 === 1 && "bg-secondary/25"
              )}
              style={{
                ["--bone-d" as string]: `${(2.9 + (r % 5) * 0.36).toFixed(2)}s`,
                animationDelay: `${(r * 0.17).toFixed(2)}s`,
              }}
            >
              {columns.map((weight, c) => (
                <ShimmerBone
                  key={c}
                  variant={c === 0 ? dialect : pickVariant(`${rowSeed}:${c}`, ROW_DIALECTS)}
                  seed={`${rowSeed}:cell:${c}`}
                  className="h-2.5"
                  rounded="sm"
                  style={{
                    flexGrow: weight,
                    maxWidth: `${[86, 94, 60, 62, 78][c % 5]}%`,
                  }}
                />
              ))}
            </div>
          );
        })}
      </div>

      {/* ——— footer — a breathing row count + page doors ——— */}
      <div className="flex items-center justify-between border-t border-border px-4 py-2.5">
        <ShimmerBone
          variant="breathe"
          seed={boneSeed("table", "footer:count", 0)}
          className="h-2.5 w-28"
          rounded="sm"
        />
        <div className="flex items-center gap-1.5">
          {[0, 1, 2].map((i) => (
            <ShimmerBone
              key={i}
              variant="blink"
              seed={boneSeed("table", "footer:page", i)}
              className="size-6 rounded-[6px]"
              rounded="md"
            />
          ))}
        </div>
      </div>
    </div>
  );
}
