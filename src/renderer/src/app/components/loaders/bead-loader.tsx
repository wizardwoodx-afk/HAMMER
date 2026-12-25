"use client";

import type { CSSProperties } from "react";
import { cn } from "../../lib/utils";
import "./bead-loader.css";

export interface BeadLoaderProps {
  /** Square box in px. Default 18. */
  size?: number;
  className?: string;
}

/** The app's own mark, working: a diagonal of light rolls through nine beads. */
export function BeadLoader({ size = 18, className }: BeadLoaderProps) {
  return (
    <span
      aria-hidden
      data-component="bead-loader"
      data-motion="essential"
      className={cn("bead-loader text-foreground", className)}
      style={{ width: size, height: size }}
    >
      {Array.from({ length: 9 }, (_, i) => (
        <span key={i} style={{ "--d": (i % 3) + Math.floor(i / 3) } as CSSProperties} />
      ))}
    </span>
  );
}
