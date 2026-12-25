"use client";

import { motion } from "framer-motion";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface NoiseOverlayProps {
  className?: string;
}

/**
 * Filmic grain layer — SVG feTurbulence texture blended over the panel,
 * "shimmering" via a stepped translate loop. Presence is governed by
 * var(--noise-opacity) (resolves to 0-level in light themes).
 */
export function NoiseOverlay({ className }: NoiseOverlayProps) {
  const reduced = useAppReducedMotion();

  return (
    <motion.div
      aria-hidden
      className={cn("bg-noise pointer-events-none absolute inset-0 z-[1] mix-blend-overlay", className)}
      style={{ opacity: "var(--noise-opacity)" }}
      animate={reduced ? undefined : { x: [0, -34, -12, -28, 0] }}
      transition={{ duration: 0.6, repeat: Infinity, ease: "linear" }}
    />
  );
}
