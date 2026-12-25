"use client";

import { motion } from "framer-motion";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const GRID_SIZES = {
  sparse: 24,
  normal: 18,
  dense: 12,
} as const;

export interface DotFieldProps {
  /** Dot spacing in px — sparse 24 / normal 18 / dense 12. */
  density?: keyof typeof GRID_SIZES;
  /** Render the slow-drifting focus glow. */
  glow?: boolean;
  className?: string;
}

/**
 * Ambient dotted engineering grid with a slow-drifting focus glow.
 * Absolute inset-0 + pointer-events-none — sits behind content.
 */
export function DotField({ density = "normal", glow = true, className }: DotFieldProps) {
  const reduced = useAppReducedMotion();
  const size = GRID_SIZES[density];

  return (
    <div
      aria-hidden
      className={cn("pointer-events-none absolute inset-0 overflow-hidden", className)}
      style={{
        backgroundImage: "radial-gradient(var(--grid-line) 1px, transparent 1px)",
        backgroundSize: `${size}px ${size}px`,
      }}
    >
      {glow && (
        <motion.div
          className="absolute h-[34rem] w-[34rem] rounded-full mix-blend-screen"
          style={{
            left: "14%",
            top: "6%",
            opacity: 0.7,
            background: "radial-gradient(circle, var(--accent-glow), transparent 70%)",
          }}
          animate={reduced ? undefined : { x: ["-12%", "24%", "-4%", "-12%"], y: ["-8%", "18%", "6%", "-8%"] }}
          transition={{ duration: 26, repeat: Infinity, ease: "easeInOut" }}
        />
      )}
    </div>
  );
}
