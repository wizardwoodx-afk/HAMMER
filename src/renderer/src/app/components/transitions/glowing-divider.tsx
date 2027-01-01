"use client";

import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   GlowingDivider — hairline with a molten runner.
   A static bg-border hairline; a 60px amber gradient segment sweeps across
   it (-100%→100%, 2.6s, linear, infinite). The sweep rides a full-width
   track so `x` percents resolve against the divider, not the segment.
   ========================================================================= */

export interface GlowingDividerProps {
  className?: string;
}

export function GlowingDivider({ className }: GlowingDividerProps) {
  const reduceMotion = useAppReducedMotion();

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      className={cn("relative h-px w-full overflow-hidden bg-border", className)}
    >
      {reduceMotion ? null : (
        <motion.div
          className="absolute inset-y-0 left-0 w-full"
          animate={{ x: ["-100%", "100%"] }}
          transition={{ duration: 2.6, repeat: Infinity, ease: "linear" }}
          aria-hidden="true"
        >
          <div className="h-full w-[60px] bg-gradient-to-r from-transparent via-primary to-transparent" />
        </motion.div>
      )}
    </div>
  );
}
