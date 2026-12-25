"use client";

/* ============================================================================
   INLINE SHIMMER — the short working word while an answer streams
   ----------------------------------------------------------------------------
   The inline text effect for streaming / short AI activity ("Writing",
   "Thinking", "Searching"), built on TextShimmer and on the delayed-loading
   hook: a response that lands in under 350ms never flashes a shimmer, and
   once shown the word stays at least 500ms.

   Accessibility: the visual is decoration. TextShimmer already hides every
   character cell and gives the word once to assistive tech; this component
   wraps the whole visual in an aria-hidden span, so the caller owns the
   visible label (the streamed answer, the row's word, the chip's copy).
   Pass `label` only when this component is the sole announcer for the state:
   it then becomes a role="status" with that accessible name.

   Motion: the light window moves by transforms only. Under the app's
   Reduced motion mode the sweep parks on the plain base word - the shimmer
   is decoration, so freezing it never makes the interface read as hung
   (unlike the spinner family, which keeps a slow turn).
   ========================================================================= */

import { cn } from "@/lib/utils";
import { useReducedMotionMode } from "@/motion/reduced-motion";
import { TextShimmer } from "./text-shimmer";
import { useDelayedLoading } from "./use-delayed-loading";

export interface InlineShimmerProps {
  /** Short activity word to shimmer, e.g. "Thinking". */
  text: string;
  /** Accessible status name. Omit when the caller already renders the label. */
  label?: string;
  /** Whether the activity is still in flight. Default true. */
  loading?: boolean;
  /** Wait before appearing, ms. Default 350. */
  delayMs?: number;
  /** Minimum time on screen once shown, ms. Default 500. */
  minVisibleMs?: number;
  className?: string;
}

/**
 * InlineShimmer — a decorative shimmering word for streaming activity.
 *
 * ```tsx
 * <InlineShimmer text="Writing" />            // caller paints the label
 * <InlineShimmer text="Thinking" label="Thinking" /> // self-announcing
 * ```
 */
export function InlineShimmer({
  text,
  label,
  loading = true,
  delayMs,
  minVisibleMs,
  className,
}: InlineShimmerProps) {
  const reducedMotion = useReducedMotionMode();
  const visible = useDelayedLoading(loading, { delayMs, minVisibleMs });

  if (!visible) return null;

  return (
    <span
      data-component="inline-shimmer"
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("inline-flex items-center align-middle", className)}
    >
      <span aria-hidden="true" className="inline-flex items-center">
        <TextShimmer text={text} active={!reducedMotion} />
      </span>
    </span>
  );
}
