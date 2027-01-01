"use client";

/* ============================================================================
   ONE-CELL LOADER — the smallest in-flight mark, on the shared clock
   ----------------------------------------------------------------------------
   One rounded cell changes alpha and scale through a named sequence instead
   of a ring of orbiting parts. The frame timeline comes from
   `one-cell-motion` and is stepped by the shared clock, so every instance on
   screen advances on one loop rather than one requestAnimationFrame each.

   Reduced motion rests on the sequence's most visible frame - a still,
   legible mark - and never subscribes to the clock at all. The stage
   announces through `role="status"`; the cell itself is decorative.
   ========================================================================= */

import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import {
  ONE_CELL_SEQUENCES,
  oneCellFrameAt,
  restingFrame,
  type OneCellSequenceId,
} from "./one-cell-motion";
import { useSharedClock } from "./shared-clock";

export interface OneCellLoaderProps extends LoaderProps {
  /** Which frame sequence to run. Default "drift". */
  sequence?: OneCellSequenceId;
}

/** Frames per second the shared clock samples at; frame data is slower. */
const CLOCK_FPS = 30;

export function OneCellLoader({
  sequence = "drift",
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: OneCellLoaderProps) {
  const reduce = useAppReducedMotion();
  const tick = useSharedClock(CLOCK_FPS, !reduce);
  const data = ONE_CELL_SEQUENCES[sequence];
  const current = reduce
    ? restingFrame(data)
    : oneCellFrameAt(data, (tick * 1000) / CLOCK_FPS, {
        frameMs: data.frameMs * SPEED[speed],
      }).frame;
  const cell = Math.max(4, Math.round(size * 0.3));

  return (
    <LoaderStage name="one cell" size={size} speed={speed} tone={tone} {...rest}>
      <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center">
        <span
          className="rounded-[32%] bg-current"
          style={{
            width: cell,
            height: cell,
            opacity: current.alpha,
            transform: `scale(${current.scale})`,
          }}
        />
      </span>
    </LoaderStage>
  );
}
