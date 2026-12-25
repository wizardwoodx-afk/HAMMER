"use client";

import { AnimatePresence, motion } from "framer-motion";
import type { HTMLMotionProps } from "framer-motion";
import { cn } from "@/lib/utils";
import { DUR_BASE, EASE_SMOOTH } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   CrossfadeSwap — keyed content swap.
   Change `swapKey` and the old content exits (opacity 0, y -8) before the
   new one enters (opacity 0→1, y 8→0). AnimatePresence mode="wait" — one
   panel on stage at a time, no layout fighting. Use for: detail panes,
   segmented views, settings tabs without direction awareness.
   ========================================================================= */

type CrossfadeSwapBaseProps = Omit<HTMLMotionProps<"div">, "initial" | "animate" | "exit" | "transition" | "children">;

export interface CrossfadeSwapProps extends CrossfadeSwapBaseProps {
  /** Change this value to swap the content. */
  swapKey: string;
  children: React.ReactNode;
}

export function CrossfadeSwap({ swapKey, className, children, ...props }: CrossfadeSwapProps) {
  const reduceMotion = useAppReducedMotion();

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={swapKey}
        className={cn(className)}
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
        animate={reduceMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
        exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -8 }}
        transition={{ duration: DUR_BASE, ease: EASE_SMOOTH }}
        {...props}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}
