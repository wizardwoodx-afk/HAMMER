"use client";

import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   LiquidDrop — the molten drop accent.
   ----------------------------------------------------------------------------
   A blob whose 8-value border-radius never stops wandering (blob-morph),
   turning slowly like surface tension keeps it moving, with a bright caustic
   sliding around inside (refract-wander) — light bending through molten
   glass. The one ornament that says "material", never "spinner".
   ========================================================================= */

export interface LiquidDropProps {
  /** Drop diameter in px. Default 56. */
  size?: number;
  className?: string;
  style?: CSSProperties;
}

export function LiquidDrop({ size = 56, className, style }: LiquidDropProps) {
  const reduced = useAppReducedMotion();

  return (
    <span
      aria-hidden
      className={cn("relative inline-block", className)}
      style={{ width: size, height: size, ...style }}
    >
      {/* the drop — radius morphs, and a whisper of rotation keeps it liquid */}
      <span
        className="absolute inset-0 block"
        style={{
          borderRadius: "42% 58% 55% 45% / 48% 44% 56% 52%",
          background:
            "linear-gradient(145deg, color-mix(in oklch, var(--ring) 55%, var(--foreground) 20%), color-mix(in oklch, var(--ring) 30%, transparent) 62%, color-mix(in oklch, var(--success) 34%, transparent))",
          boxShadow:
            "inset 0 2px 6px oklch(1 0 0 / 0.28), inset 0 -3px 8px oklch(0 0 0 / 0.3), 0 6px 18px -6px var(--accent-glow)",
          ...(reduced
            ? null
            : {
                animation:
                  "blob-morph 9s ease-in-out infinite, whirl 28s linear infinite",
              }),
        }}
      >
        {/* refraction — the bright caustic wandering under the surface */}
        <span
          className="absolute left-[16%] top-[14%] block h-[42%] w-[52%] opacity-70"
          style={{
            borderRadius: "60% 40% 55% 45% / 55% 60% 40% 45%",
            background:
              "linear-gradient(120deg, oklch(1 0 0 / 0.34), transparent 70%)",
            filter: `blur(${Math.max(1.5, size * 0.05)}px)`,
            ...(reduced ? null : { animation: "refract-wander 5.6s ease-in-out infinite" }),
          }}
        />
        {/* the specular pin — light caught on the meniscus */}
        <span
          className="absolute left-[22%] top-[20%] block h-[13%] w-[20%] rounded-full"
          style={{
            background: "oklch(1 0 0 / 0.5)",
            filter: `blur(${Math.max(1, size * 0.02)}px)`,
            ...(reduced ? null : { animation: "breathe 4.5s ease-in-out infinite" }),
          }}
        />
      </span>
    </span>
  );
}
