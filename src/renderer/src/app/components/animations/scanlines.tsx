"use client";



import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const LINE_ALPHA = {
  subtle: 0.06,
  medium: 0.11,
} as const;

export interface ScanlinesProps {
  intensity?: "subtle" | "medium";
  /** Render the traveling bright scan bar. */
  sweep?: boolean;
  className?: string;
}

/**
 * CRT scanline texture (2px period) with an optional traveling scan bar.
 * var(--scanline-opacity) is the master presence dial — 0 in light themes
 * means the component stays mounted but invisible by design.
 */
export function Scanlines({ intensity = "subtle", sweep = true, className }: ScanlinesProps) {
  const reduced = useAppReducedMotion();
  const alpha = LINE_ALPHA[intensity];

  return (
    <div aria-hidden className={cn("pointer-events-none absolute inset-0 overflow-hidden", className)}>
      <div
        className="absolute inset-0"
        style={{
          opacity: "calc(var(--scanline-opacity) * 12)",
          backgroundImage: `repeating-linear-gradient(to bottom, rgba(0, 0, 0, ${alpha}) 0px, rgba(0, 0, 0, ${alpha}) 1px, transparent 1px, transparent 2px)`,
        }}
      />
      {sweep && (
        <div
          className={cn(
            "absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-transparent via-white/[0.04] to-transparent",
            !reduced && "animate-scan-sweep",
          )}
          style={{ opacity: "calc(var(--scanline-opacity) * 8)" }}
        />
      )}
    </div>
  );
}
