"use client";

import { motion } from "framer-motion";
import type { HTMLMotionProps } from "framer-motion";
import { cn } from "@/lib/utils";
import { DUR_SLOW, EASE_SMOOTH } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   BlurReveal — the signature text/article entrance.
   Content resolves into focus: opacity 0→1, blur 8px→0, y 10→0.
   Runs when the element enters the viewport. Remount (key change) to re-run,
   or pass once={false} to re-run on every re-entry.
   ========================================================================= */

type BlurRevealBaseProps = Omit<
  HTMLMotionProps<"div">,
  "initial" | "whileInView" | "viewport" | "transition"
>;

export interface BlurRevealProps extends BlurRevealBaseProps {
  /** Seconds before the reveal begins. */
  delay?: number;
  /** Vertical travel in px (start offset). Defaults to 10. */
  y?: number;
  /** Animate only the first time the element enters the viewport. */
  once?: boolean;
}

export function BlurReveal({
  delay = 0,
  y = 10,
  once = true,
  className,
  children,
  ...props
}: BlurRevealProps) {
  const reduceMotion = useAppReducedMotion();

  return (
    <motion.div
      className={cn(className)}
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y, filter: "blur(8px)" }}
      whileInView={reduceMotion ? { opacity: 1 } : { opacity: 1, y: 0, filter: "blur(0px)" }}
      viewport={{ once, margin: "-32px" }}
      transition={{ duration: DUR_SLOW, ease: EASE_SMOOTH, delay }}
      {...props}
    >
      {children}
    </motion.div>
  );
}
