"use client";

/* ============================================================================
   SELFIMPULSE — the in-service loader set
   ----------------------------------------------------------------------------
   One visible language for loading across the app:
   the mark carries the fact that work is in flight (the nine beads for a
   page, the small radar inline), and the label carries the word for the region, shimmering on the
   letter swell (LiveWord in fade-glow-text.tsx). Motion mode is the
   app's own setting, never the OS: under Reduced the radar turns slowly
   instead of freezing and the label stays fully legible.

     OsLoader        the one page / panel loader: beads + the word for the
                     region that is coming online. Never a button.
     QuietLoader     the same page loader where the label carries everything:
                     the mark stands still under Reduced motion.
     InlineActivity  the one inline indicator: radar + the word working in
                     place, for a row, a chip, or a control.

   Each announces through role="status" with a real text label (visually
   hidden unless asked for). No information lives in the animation alone.

   WAIT UX (use-delayed-loading.ts): a fast response shows nothing at all.
   The indicator only appears after 350ms of continuous loading and, once
   shown, stays for at least 500ms so it never flickers. A call site that
   keeps the loader mounted passes `loading`; the default (true) preserves
   the old always-visible behaviour.
   ========================================================================= */

import { LiveWord } from "./fade-glow-text";
import { cn } from "../../lib/utils";
import { useAppReducedMotion } from "../../lib/use-app-reduced-motion";
import { BeadLoader } from "./bead-loader";
import { RadarSpinner } from "./radar-spinner";
import { useDelayedLoading } from "./use-delayed-loading";

/** One convention for every activity word: it trails off with an ellipsis. */
function withEllipsis(label: string): string {
  return /(?:…|\.\.\.)\s*$/.test(label) ? label : `${label}…`;
}

export interface OsLoaderProps {
  /** Announced to assistive tech and painted when showLabel. Default "Loading". */
  label?: string;
  /** Paint the label beside the radar instead of hiding it. Default true. */
  showLabel?: boolean;
  className?: string;
  /** Whether the work is still in flight. Default true (render while mounted). */
  loading?: boolean;
  /** Wait before appearing, ms. Default 350. */
  delayMs?: number;
  /** Minimum time on screen once shown, ms. Default 500. */
  minVisibleMs?: number;
}

/**
 * OsLoader — the page / panel loader.
 *
 * ```tsx
 * <OsLoader label="Loading sessions" />
 * ```
 */
export function OsLoader({
  label = "Loading",
  showLabel = true,
  className,
  loading = true,
  delayMs,
  minVisibleMs,
}: OsLoaderProps) {
  const visible = useDelayedLoading(loading, { delayMs, minVisibleMs });
  if (!visible) return null;
  const text = withEllipsis(label);
  return (
    <span role="status" className={cn("inline-flex items-center gap-2 align-middle", className)}>
      <BeadLoader size={18} />
      {showLabel ? (
        <LiveWord text={text} className="loader-word whitespace-nowrap text-[length:var(--t-12)]" />
      ) : (
        <span className="sr-only">{text}</span>
      )}
    </span>
  );
}

export interface QuietLoaderProps {
  /** Announced to assistive tech and painted beside the mark. Default "Loading". */
  label?: string;
  /** Paint the label beside the mark instead of hiding it. Default true. */
  showLabel?: boolean;
  className?: string;
  /** Whether the work is still in flight. Default true (render while mounted). */
  loading?: boolean;
  /** Wait before appearing, ms. Default 350. */
  delayMs?: number;
  /** Minimum time on screen once shown, ms. Default 500. */
  minVisibleMs?: number;
}

/**
 * QuietLoader — the calm page / stage loader.
 *
 * The same wait law and the same radar language as OsLoader, with one
 * difference: under the app's Reduced motion mode the mark is static instead
 * of sweeping. It is only used where the text label already says everything,
 * so nothing is lost when the motion stops.
 *
 * ```tsx
 * <QuietLoader label="Loading sessions" />
 * ```
 */
export function QuietLoader({
  label = "Loading",
  showLabel = true,
  className,
  loading = true,
  delayMs,
  minVisibleMs,
}: QuietLoaderProps) {
  const reduced = useAppReducedMotion();
  const visible = useDelayedLoading(loading, { delayMs, minVisibleMs });
  if (!visible) return null;
  const text = withEllipsis(label);
  return (
    <span role="status" className={cn("inline-flex items-center gap-2 align-middle", className)}>
      <RadarSpinner size={16} className="text-ring" still={reduced} />
      {showLabel ? (
        <span className="text-[length:var(--t-12)] text-muted-foreground">{text}</span>
      ) : (
        <span className="sr-only">{text}</span>
      )}
    </span>
  );
}

export interface InlineActivityProps {
  /** Announced to assistive tech, and painted when showLabel. Default "Working". */
  label?: string;
  /** Paint the label beside the radar instead of hiding it. Default true. */
  showLabel?: boolean;
  className?: string;
  /** Whether the work is still in flight. Default true (render while mounted). */
  loading?: boolean;
  /** Wait before appearing, ms. Default 350. */
  delayMs?: number;
  /** Minimum time on screen once shown, ms. Default 500. */
  minVisibleMs?: number;
}

/**
 * InlineActivity — the inline indicator for rows, chips and controls.
 */
export function InlineActivity({
  label = "Working",
  showLabel = true,
  className,
  loading = true,
  delayMs,
  minVisibleMs,
}: InlineActivityProps) {
  const visible = useDelayedLoading(loading, { delayMs, minVisibleMs });
  if (!visible) return null;
  const text = withEllipsis(label);
  return (
    <span role="status" className={cn("inline-flex items-center gap-1.5 align-middle", className)}>
      <RadarSpinner size={14} className="text-ring" />
      {showLabel ? (
        <LiveWord text={text} className="loader-word whitespace-nowrap text-[length:var(--t-11)]" />
      ) : (
        <span className="sr-only">{text}</span>
      )}
    </span>
  );
}

/**
 * ApertureLoader — the historical name the modules already import. It is the
 * same component as OsLoader; kept as an alias so the one implementation has
 * one home while old imports keep working.
 */
export const ApertureLoader = OsLoader;
