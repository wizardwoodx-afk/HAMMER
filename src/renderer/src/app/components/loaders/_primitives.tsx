"use client";

import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Loop pacing — maps to duration multipliers 1.5× / 1× / 0.6×. */
export type LoaderSpeed = "slow" | "normal" | "fast";

/** Color emphasis — `fg` also drives `currentColor` inside SVG stages. */
export type LoaderTone = "primary" | "muted" | "success";

/** Standard loader API (module LAW) — shared by every loader in this module. */
export interface LoaderProps {
  /** Pixel size of the square stage. Default 48. */
  size?: number;
  className?: string;
  /** Caption rendered under the stage. */
  label?: string;
  /** Render the caption. Default false. */
  showLabel?: boolean;
  /** Loop pace. Default "normal". */
  speed?: LoaderSpeed;
  /** Color emphasis. Default "primary". */
  tone?: LoaderTone;
}

/** `speed` → duration multiplier (slow 1.5× / normal 1× / fast 0.6×). */
export const SPEED: Record<LoaderSpeed, number> = {
  slow: 1.5,
  normal: 1,
  fast: 0.6,
};

/** Tailwind token classes per tone — `fg` paints `currentColor` on the root. */
export const TONE_CLASSES: Record<LoaderTone, { fg: string; bg: string }> = {
  primary: { fg: "text-primary", bg: "bg-primary" },
  muted: { fg: "text-muted-foreground", bg: "bg-muted-foreground" },
  success: { fg: "text-success", bg: "bg-success" },
};

/** Internal chrome props for `LoaderStage` — not part of the public API. */
export interface LoaderStageProps
  extends Omit<
      ComponentPropsWithoutRef<"div">,
      keyof LoaderProps | "children"
    >,
    LoaderProps {
  /** Intrinsic loader name — caption fallback + accessible label. */
  name: string;
  /** Stage width multiplier (internal — text-metaphor loaders go wide). */
  aspect?: number;
  children?: ReactNode;
}

/**
 * LoaderStage — shared chrome for every loader: a fixed-size stage
 * (`aspect` × `size`) with the visual centered, the tone painted as
 * `currentColor` on the root, and an optional `.text-micro` caption.
 */
export function LoaderStage({
  size = 48,
  aspect = 1,
  className,
  label,
  showLabel = false,
  speed: _speed,
  tone = "primary",
  name,
  children,
  ...rest
}: LoaderStageProps) {
  return (
    <div
      {...rest}
      role="status"
      aria-label={label ?? name}
      className={cn(
        "inline-flex select-none flex-col items-center",
        TONE_CLASSES[tone].fg,
        className,
      )}
    >
      <div
        className="relative shrink-0"
        style={{ width: Math.round(size * aspect), height: size }}
      >
        {children}
      </div>
      {showLabel ? (
        <span className="text-micro mt-2.5 text-muted-foreground">
          {label ?? name}
        </span>
      ) : null}
    </div>
  );
}
