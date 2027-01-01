"use client";

import { Children, isValidElement } from "react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { DUR_SLOW, EASE_SNAPPY } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   PageReveal — full-panel orchestration for the boot → workspace handoff.
   Each direct child rises (y 18→0 + fade) with a cascading delay of
   index × 0.07, while a full-size bg-background curtain slides up and away
   (y 0 → "-100%", DUR_SLOW, EASE_SNAPPY) to reveal the grid beneath.
   Pass `active` = false for the covered state; flip it to true to run the
   handoff (flipping back re-arms it).
   ========================================================================= */

export interface PageRevealProps {
  /** Run the reveal when true; re-arm when false. */
  active: boolean;
  children: React.ReactNode;
  /** Applied to the layout container — e.g. `grid grid-cols-3 gap-3`. */
  className?: string;
}

export function PageReveal({ active, children, className }: PageRevealProps) {
  const reduceMotion = useAppReducedMotion();
  const items = Children.toArray(children);

  return (
    <div className={cn("relative overflow-hidden", className)}>
      {items.map((child, index) => {
        const key = isValidElement(child) ? child.key : null;
        return (
          <motion.div
            key={key ?? index}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 18 }}
            animate={
              active
                ? reduceMotion
                  ? { opacity: 1 }
                  : { opacity: 1, y: 0 }
                : reduceMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 18 }
            }
            transition={{ duration: DUR_SLOW, ease: EASE_SNAPPY, delay: index * 0.07 }}
          >
            {child}
          </motion.div>
        );
      })}

      {/* Curtain — covers the grid until active, then lifts away. */}
      <motion.div
        className="absolute inset-0 z-10 bg-background"
        style={{ pointerEvents: active ? "none" : "auto" }}
        initial={reduceMotion ? { opacity: 1 } : { y: 0 }}
        animate={reduceMotion ? { opacity: active ? 0 : 1 } : { y: active ? "-100%" : 0 }}
        transition={{ duration: DUR_SLOW, ease: EASE_SNAPPY }}
        aria-hidden="true"
      />
    </div>
  );
}
