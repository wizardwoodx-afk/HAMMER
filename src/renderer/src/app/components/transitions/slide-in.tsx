"use client";

import { motion } from "framer-motion";
import type { HTMLMotionProps } from "framer-motion";
import { cn } from "@/lib/utils";
import { DUR_SLOW, EASE_SWIFT } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   SlideIn — directional entrance with a subtle shear.
   Slides in from an edge (default 24px) while fading; horizontal entrances
   lean 2deg on the leading edge and straighten as they arrive — the "clip"
   feel of a machined part sliding into its slot.
   ========================================================================= */

export type SlideDirection = "left" | "right" | "top" | "bottom";

type SlideInBaseProps = Omit<HTMLMotionProps<"div">, "initial" | "animate" | "transition">;

export interface SlideInProps extends SlideInBaseProps {
  /** Which edge the content arrives from. */
  from: SlideDirection;
  /** Seconds before the slide begins. */
  delay?: number;
  /** Travel distance in px. Defaults to 24. */
  distance?: number;
}

export function SlideIn({
  from,
  delay = 0,
  distance = 24,
  className,
  children,
  ...props
}: SlideInProps) {
  const reduceMotion = useAppReducedMotion();

  const horizontal = from === "left" || from === "right";
  const forward = from === "left" || from === "top";

  const offset = horizontal
    ? { x: forward ? -distance : distance }
    : { y: forward ? -distance : distance };

  return (
    <motion.div
      className={cn(className)}
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, ...offset, skewX: horizontal ? (forward ? 2 : -2) : 0 }}
      animate={reduceMotion ? { opacity: 1 } : { opacity: 1, x: 0, y: 0, skewX: 0 }}
      transition={{ duration: DUR_SLOW, ease: EASE_SWIFT, delay }}
      {...props}
    >
      {children}
    </motion.div>
  );
}
