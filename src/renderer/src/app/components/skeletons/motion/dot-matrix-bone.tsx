"use client";

import type { CSSProperties, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { jitterStyle } from "./jitter";
import { useBoneMotion } from "./motion-context";

/* ============================================================================
   DotMatrixBone — the reticle that is still finding focus.
   ----------------------------------------------------------------------------
   The Speakeasy school of ambient framing: four corner brackets built from
   twinkling dots, like the focus reticle of a camera that has not locked on
   yet. Each dot twinkles on its own detuned clock (no two ever agree), and
   the whole bracket set rides a sub-pixel float — a frame that is clearly
   LIVE, clearly waiting for the content it will embrace.

   Where it shines: wrapping hero wells, empty states, module headers —
   anywhere the arriving content deserves to be framed as the subject.
   Pure-CSS motion; the dots are spans, the twinkle is keyframes.
   ========================================================================= */

/* the L of one bracket, as grid cells: "on" dots along two edges
   sharing a corner. 3x3 grid, dots on: top row + left column */
const BRACKET_CELLS: ReadonlyArray<{
  col: number;
  row: number;
}> = [
  { col: 1, row: 1 },
  { col: 2, row: 1 },
  { col: 3, row: 1 },
  { col: 1, row: 2 },
  { col: 1, row: 3 },
];

export interface DotMatrixBoneProps extends HTMLAttributes<HTMLDivElement> {
  /** inset of the bracket frame from each corner (default 10px) */
  inset?: string;
  /** dot size (default 2px) */
  dotSize?: string;
  /** stable identity for the detune engine */
  seed?: string;
  /** base twinkle period, seconds (default 4.2) */
  duration?: number;
  /** organic desync on/off — default ON */
  living?: boolean;
  /** dim the bracket to a whisper (for busy surfaces) */
  quiet?: boolean;
}

export function DotMatrixBone({
  inset = "10px",
  dotSize = "2px",
  seed = "dmx-bracket",
  duration = 4.2,
  living = true,
  quiet = false,
  className,
  style,
  children,
  ...props
}: DotMatrixBoneProps) {
  /* the whole reticle floats on its own slow clock — detuned once for
     the frame, so the four brackets breathe as one instrument */
  const motionOn = useBoneMotion();
  const floatClock: CSSProperties = living && motionOn
    ? jitterStyle(`${seed}:float`, { duration: 9, delay: 0, amount: 0.2, span: 0.4 })
    : { animationDelay: "0s" };

  return (
    <div
      className={cn("relative", className)}
      style={style}
      role="presentation"
      {...props}
    >
      {children}
      {/* the four brackets — one per corner, each a 3x3 L of twinkling dots */}
      {(
        [
          { corner: "top", side: "left", rotate: 0 },
          { corner: "top", side: "right", rotate: 90 },
          { corner: "bottom", side: "right", rotate: 180 },
          { corner: "bottom", side: "left", rotate: 270 },
        ] as const
      ).map((frame, f) => (
        <span
          key={`${frame.corner}-${frame.side}`}
          aria-hidden
          className={cn("pointer-events-none absolute z-0", motionOn && "dmx-float")}
          style={{
            top: frame.corner === "top" ? inset : undefined,
            bottom: frame.corner === "bottom" ? inset : undefined,
            left: frame.side === "left" ? inset : undefined,
            right: frame.side === "right" ? inset : undefined,
            ...floatClock,
          }}
        >
          {/* rotation rides its own wrapper — the float animation owns
              the outer transform, the bracket owns its own orientation */}
          <span
            className="inline-block"
            style={frame.rotate ? { transform: `rotate(${frame.rotate}deg)` } : undefined}
          >
            <span
              className="grid"
              style={{
                gridTemplateColumns: `repeat(3, ${dotSize})`,
                gridTemplateRows: `repeat(3, ${dotSize})`,
                gap: "2px",
                opacity: quiet ? 0.5 : 1,
              }}
            >
              {BRACKET_CELLS.map((cell, d) => {
                /* every dot across every bracket gets its own detuned
                   clock — the twinkle never marches */
                const clock: CSSProperties = living && motionOn
                  ? jitterStyle(`${seed}:${f}:${d}`, {
                      duration,
                      delay: 0,
                      amount: 0.3,
                      span: 0.5,
                    })
                  : { animationDelay: "0s" };
                return (
                  <span
                    key={`${cell.col}-${cell.row}`}
                    className="dmx-dot"
                    style={{
                      gridColumn: cell.col,
                      gridRow: cell.row,
                      ["--dmx-dot" as string]: dotSize,
                      ...(motionOn ? null : { animation: "none" }),
                      ...clock,
                    }}
                  />
                );
              })}
            </span>
          </span>
        </span>
      ))}
    </div>
  );
}
