"use client";

import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useBoneMotion } from "./motion-context";

/* ============================================================================
   MorphReveal — the hand-off where the skeleton becomes the content.
   ----------------------------------------------------------------------------
   A skeleton that simply vanishes reads as a swap; a skeleton that DISSOLVES
   — drifting up a hair, blurring out, fading — while the real content rises
   beneath it reads as a becoming. The skeleton stays mounted as an absolute
   layer over the arriving children, plays morph-dissolve (one-shot,
   forwards), and unmounts only after the dissolve has fully passed, so the
   two surfaces overlap for the whole crossfade and neither jump-cuts.

   Two honest floors:
   - If `morphed` is already true on mount (a module whose chunk was warm),
     there is nothing to dissolve: no skeleton layer is ever painted.
   - Under reduced motion the layer is skipped entirely and the content
     simply appears. A dissolve is exactly the kind of large-area motion that
     setting asks us to drop; the status line inside the skeleton already
     carried the information.
   ========================================================================= */

export interface MorphRevealProps {
  /** the moment of arrival — flips the dissolve on and mounts the children */
  morphed: boolean;
  /** the outgoing layer — the skeleton about to become the content */
  skeleton: ReactNode;
  /** the arriving layer */
  children: ReactNode;
  /** how long the dissolve runs before the layer unmounts (default 470ms,
   *  the house --dur-slow plus a breath of overlap) */
  durationMs?: number;
}

export function MorphReveal({
  morphed,
  skeleton,
  children,
  durationMs = 470,
}: MorphRevealProps) {
  const motionOn = useBoneMotion();
  /* the skeleton layer stays until the dissolve has fully passed —
     one lifecycle timer, not an animation loop. A warm mount starts gone. */
  const [layerGone, setLayerGone] = useState(morphed);

  useEffect(() => {
    if (!morphed) {
      /* a replay re-arms the skeleton layer */
      setLayerGone(false);
      return;
    }
    const t = setTimeout(() => setLayerGone(true), durationMs);
    return () => clearTimeout(t);
  }, [morphed, durationMs]);

  if (!motionOn) {
    return (
      <div className="relative h-full w-full">
        {morphed ? <div className="h-full w-full">{children}</div> : skeleton}
      </div>
    );
  }

  return (
    <div className="relative h-full w-full">
      {/* the skeleton — in place until the reveal, dissolving through it */}
      {!layerGone && (
        <div
          aria-hidden={morphed || undefined}
          className={cn("absolute inset-0 z-10", morphed && "morph-exit")}
        >
          {skeleton}
        </div>
      )}
      {/* the content — mounts as the dissolve begins, rises on its own
          house entrance beneath the outgoing layer */}
      {morphed && <div className="h-full w-full">{children}</div>}
    </div>
  );
}
