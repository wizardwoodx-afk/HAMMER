"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { DUR_FAST, EASE_SWIFT, SPRING_BOUNCY } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   TabTransition — direction-aware tab content.
   Tracks the previous index to derive direction: forward content enters
   from the leading edge (x ±20, SPRING_BOUNCY — the spring carries it
   subtly past zero and settles), the outgoing content continues travel and
   exits at x ∓16 with a fast tween. Wrap-around is detected via `total`
   (last → first reads as forward).
   ========================================================================= */

export interface TabTransitionProps {
  /** Current tab index. */
  index: number;
  /** Total tab count — used to detect wrap-around direction. */
  total: number;
  children: React.ReactNode;
  className?: string;
}

export function TabTransition({ index, total, children, className }: TabTransitionProps) {
  const reduceMotion = useAppReducedMotion();

  // Adjust-state-on-prop-change (React-blessed pattern) to keep the previous
  // index around for direction comparison.
  const [prevIndex, setPrevIndex] = useState(index);
  if (prevIndex !== index) {
    setPrevIndex(index);
  }

  // +1 forward, -1 backward; wrap-around flips the naive comparison.
  const forward =
    prevIndex === total - 1 && index === 0
      ? true
      : prevIndex === 0 && index === total - 1
        ? false
        : index >= prevIndex;
  const direction = forward ? 1 : -1;

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={index}
        className={cn(className)}
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, x: 20 * direction }}
        animate={reduceMotion ? { opacity: 1 } : { opacity: 1, x: 0 }}
        exit={reduceMotion ? { opacity: 0 } : { opacity: 0, x: -16 * direction }}
        transition={reduceMotion ? { duration: DUR_FAST, ease: EASE_SWIFT } : SPRING_BOUNCY}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}
