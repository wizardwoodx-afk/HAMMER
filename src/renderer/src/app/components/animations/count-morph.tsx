"use client";

import { AnimatePresence, motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   CountMorph — the number that morphs on change.
   ----------------------------------------------------------------------------
   A controlled counter: change `value` and the old figure slides up and out
   while the new one slides up from below, crossfading mid-flight. Tabular
   numerals keep the columns steady while digits churn — nothing wobbles
   but the number itself.
   ========================================================================= */

export interface CountMorphProps {
  /** The number to show. Change it to trigger the morph. */
  value: number;
  className?: string;
  /** Decimal places to render. Default 0. */
  decimals?: number;
}

export function CountMorph({ value, className, decimals = 0 }: CountMorphProps) {
  const reduced = useAppReducedMotion();

  return (
    <span
      className={cn("tabular-nums relative inline-flex overflow-hidden", className)}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={value}
          className="inline-block tabular-nums"
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: "62%" }}
          animate={reduced ? { opacity: 1 } : { opacity: 1, y: "0%" }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, y: "-62%" }}
          transition={
            reduced
              ? { duration: 0.18, ease: [0.4, 0, 0.2, 1] }
              : { duration: 0.34, ease: [0.32, 0.72, 0, 1] }
          }
        >
          {value.toFixed(decimals)}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
