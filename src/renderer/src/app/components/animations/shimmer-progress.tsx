"use client";

import { motion } from "framer-motion";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface ShimmerProgressProps {
  /** 0–1 completion. */
  value: number;
  /** Render the mono % readout. */
  showLabel?: boolean;
  tone?: "primary" | "success";
  className?: string;
}

/**
 * Progress bar with a spring-driven fill and a traveling `.shimmer-bg` shine
 * riding on top of it.
 */
export function ShimmerProgress({ value, showLabel = false, tone = "primary", className }: ShimmerProgressProps) {
  const reduced = useAppReducedMotion();
  const clamped = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
  const pct = `${(clamped * 100).toFixed(1)}%`;
  const fillTone = tone === "success" ? "bg-success" : "bg-primary";

  return (
    <div className={cn("flex w-full items-center gap-3", className)}>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
        {reduced ? (
          <div className={cn("h-full rounded-full", fillTone)} style={{ width: pct }} />
        ) : (
          <motion.div
            className={cn("relative h-full overflow-hidden rounded-full", fillTone)}
            initial={{ width: "0%" }}
            animate={{ width: pct }}
            transition={{ type: "spring", stiffness: 120, damping: 24 }}
          >
            <div aria-hidden className="shimmer-bg absolute inset-0 rounded-full" />
          </motion.div>
        )}
      </div>
      {showLabel && (
        <span className="w-11 text-right font-mono text-xs tabular-nums text-muted-foreground">
          {Math.round(clamped * 100)}%
        </span>
      )}
    </div>
  );
}
