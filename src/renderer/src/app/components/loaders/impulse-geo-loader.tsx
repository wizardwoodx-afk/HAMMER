"use client";

import { cn } from "@/lib/utils";

/* ============================================================================
   SiGeoLoader — crisp geometric status indicator
   ----------------------------------------------------------------------------
   Precision developer-tool styling: a chamfered outer frame, counter-
   rotating inner diamond, and breathing core node. Pure CSS transform/opacity
   only — no JS animation loop, degrades to a calm static glyph under
   prefers-reduced-motion and data-motion-mode="reduced".
   ========================================================================= */

export interface SiGeoLoaderProps {
  /** Pixel size of the square viewport. Default 16. */
  size?: number;
  /** Screen-reader label. Default "Loading". */
  label?: string;
  /** Visual tone. */
  tone?: "accent" | "muted" | "foreground";
  className?: string;
}

const TONE_CLASS: Record<NonNullable<SiGeoLoaderProps["tone"]>, string> = {
  accent: "text-ring",
  muted: "text-muted-foreground",
  foreground: "text-foreground",
};

export function SiGeoLoader({
  size = 16,
  label = "Loading",
  tone = "accent",
  className,
}: SiGeoLoaderProps) {
  return (
    <span
      role="status"
      aria-label={label}
      className={cn(
        "inline-flex shrink-0 items-center justify-center align-middle",
        TONE_CLASS[tone],
        className,
      )}
      style={{ width: size, height: size }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        focusable="false"
      >
        <rect
          className="si-geo-outer"
          x="3.5"
          y="3.5"
          width="17"
          height="17"
          rx="4"
          stroke="currentColor"
          strokeOpacity="0.32"
          strokeWidth="1.5"
          strokeDasharray="18 8"
        />
        <rect
          className="si-geo-inner"
          x="7.5"
          y="7.5"
          width="9"
          height="9"
          rx="2"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <circle className="si-geo-core" cx="12" cy="12" r="2" fill="currentColor" />
      </svg>
    </span>
  );
}
