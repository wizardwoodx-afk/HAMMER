"use client";

/* ============================================================================
   PROGRESS LOADER — honest progress, no fake percentages
   ----------------------------------------------------------------------------
   One bar with two truths:

     DETERMINATE  a real 0-100 reading arrives. It is clamped (never shown
                  outside the track), rounded once for the ARIA value and the
                  readout, and painted with a scaleX transform - a progress
                  update can never trigger layout. It renders immediately: a
                  real number is information, not a flash-prone indicator, so
                  the delayed-loading rule does not apply to it.
     INDETERMINATE  no value is known (omitted, null, NaN, Infinity). The bar
                  says exactly that: no aria-valuenow, no percent readout, one
                  calm sliding segment, and the segment only appears after the
                  usual 350ms delay and holds 500ms minimum.

   Switching from unknown to known is honest in both directions: the moment a
   value exists the bar becomes determinate; if the value disappears it falls
   back to the delayed indeterminate segment.

   Motion: only transform (scaleX / translateX) is ever animated. Under the
   app's Reduced motion mode the segment parks as a static sliver and the
   determinate fill snaps to its value with no transition.
   ========================================================================= */

import { cn } from "@/lib/utils";
import { useDelayedLoading } from "./use-delayed-loading";
import "./progress-loader.css";

/**
 * Clamp a real progress reading to 0-100, or null when no honest value is
 * known (omitted, null, NaN, ±Infinity).
 */
export function normalizeProgress(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, value));
}

export interface ProgressLoaderProps {
  /** Real progress 0-100, clamped. Omit / null while unknown → indeterminate. */
  value?: number | null;
  /** Accessible name of the operation. Default "Loading". */
  label?: string;
  /** Paint the tabular-nums percent beside the track (determinate only). Default false. */
  showValue?: boolean;
  /** 4px (sm) or 6px (md) track. Default md. */
  size?: "sm" | "md";
  /** In-flight state for the indeterminate branch (delayed rule). Default true. */
  loading?: boolean;
  /** Wait before the indeterminate segment appears, ms. Default 350. */
  delayMs?: number;
  /** Minimum time the indeterminate segment stays, ms. Default 500. */
  minVisibleMs?: number;
  className?: string;
}

/**
 * ProgressLoader — a determinate bar when a value is known, an honest
 * indeterminate segment when it is not.
 *
 * ```tsx
 * <ProgressLoader value={uploaded} label="Uploading assets" showValue />
 * <ProgressLoader label="Preparing download" /> // no value → indeterminate
 * ```
 */
export function ProgressLoader({
  value,
  label = "Loading",
  showValue = false,
  size = "md",
  loading = true,
  delayMs,
  minVisibleMs,
  className,
}: ProgressLoaderProps) {
  const progress = normalizeProgress(value);
  const visible = useDelayedLoading(progress === null && loading, { delayMs, minVisibleMs });

  if (progress !== null) {
    const rounded = Math.round(progress);
    const track = (
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={rounded}
        data-component="progress-loader"
        data-state={rounded >= 100 ? "complete" : "determinate"}
        data-size={size}
        className={cn("progress-loader", className)}
      >
        <div
          className="progress-loader__fill"
          data-indeterminate="false"
          style={{ transform: `scaleX(${progress / 100})` }}
        />
      </div>
    );

    if (!showValue) return track;

    return (
      <div className="progress-loader__row">
        {track}
        <span className="progress-loader__value" aria-hidden="true">
          {rounded}%
        </span>
      </div>
    );
  }

  if (!visible) return null;

  return (
    <div
      role="progressbar"
      aria-label={label}
      data-component="progress-loader"
      data-state="indeterminate"
      data-size={size}
      className={cn("progress-loader", className)}
    >
      <div className="progress-loader__fill" data-indeterminate="true" />
    </div>
  );
}
