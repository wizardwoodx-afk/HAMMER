/* SelfImpulse motion system. All rights reserved. */

import type { CSSProperties } from "react";
import { cn } from "../../lib/utils";
import "./radar-spinner.css";

export interface RadarSpinnerProps {
  /** Square box in px. 16 is the inline activity-spinner size. */
  size?: number;
  className?: string;
  style?: CSSProperties;
  /** Accessible name when the spinner stands alone; omit beside a text label. */
  label?: string;
  /**
   * Paint the mark without its sweep. The calm tier: use it where a text
   * label already says what is happening, so nothing depends on the motion.
   */
  still?: boolean;
}

/**
 * The activity spinner: a 5×5 dot grid whose lit head sweeps clockwise,
 * painted by one element through a dot-grid mask over pre-rendered frames.
 * Keep every spinner to one element with no per-dot CSS animation: lists show
 * many at once, and the baked frames advance on the browser's own clock.
 */
export function RadarSpinner({ size = 16, className, style, label, still }: RadarSpinnerProps) {
  return (
    <span
      data-component="radar-spinner"
      data-slot="radar-spinner-dots"
      data-motion="essential"
      data-radar-motion={still ? "still" : undefined}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("text-muted-foreground", className)}
      style={
        {
          "--radar-spinner-width": `${size}px`,
          "--radar-spinner-height": `${size}px`,
          ...style,
        } as CSSProperties
      }
    />
  );
}
