"use client";

import { motion } from "framer-motion";
import type { HTMLMotionProps } from "framer-motion";
import { cn } from "@/lib/utils";
import { DUR_BASE, EASE_SMOOTH, SPRING_SOFT } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   ScaleFadeIn — pop entrance for cards, popovers, confirmations.
   scale 0.92→1 + opacity on a soft spring. Choose the transform origin to
   match where the element grows from (popovers: top).
   ========================================================================= */

type ScaleFadeInBaseProps = Omit<HTMLMotionProps<"div">, "initial" | "animate" | "transition">;

export interface ScaleFadeInProps extends ScaleFadeInBaseProps {
  /** Seconds before the pop begins. */
  delay?: number;
  /** Transform origin for the scale. Defaults to "center". */
  origin?: "center" | "top" | "bottom";
}

export function ScaleFadeIn({
  delay = 0,
  origin = "center",
  className,
  children,
  ...props
}: ScaleFadeInProps) {
  const reduceMotion = useAppReducedMotion();

  return (
    <motion.div
      className={cn(className)}
      style={{ transformOrigin: origin }}
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92 }}
      animate={reduceMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
      transition={reduceMotion ? { duration: DUR_BASE, ease: EASE_SMOOTH, delay } : { ...SPRING_SOFT, delay }}
      {...props}
    >
      {children}
    </motion.div>
  );
}
