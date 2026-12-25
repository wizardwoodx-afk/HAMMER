"use client";

import { motion } from "framer-motion";
import type { HTMLMotionProps } from "framer-motion";
import { cn } from "@/lib/utils";
import { DUR_FAST, EASE_SMOOTH } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   ElasticScaleIn — scale 0.6→1 on a loose spring, with the fade riding
   ahead of it.
   ----------------------------------------------------------------------------
   The bouncier sibling of ScaleFadeIn: a low-damping spring overshoots once
   and wobbles home — the entrance for things that arrive with energy
   (badges landing, toasts popping, rewards unlocking).
   ========================================================================= */

type ElasticScaleInBaseProps = Omit<
  HTMLMotionProps<"div">,
  "initial" | "animate" | "transition"
>;

export interface ElasticScaleInProps extends ElasticScaleInBaseProps {
  /** Seconds before the pop begins. Default 0. */
  delay?: number;
  /** Spring stiffness. Default 460. */
  stiffness?: number;
  /** Spring damping — lower bounces longer. Default 16. */
  damping?: number;
}

export function ElasticScaleIn({
  delay = 0,
  stiffness = 460,
  damping = 16,
  className,
  children,
  ...props
}: ElasticScaleInProps) {
  const reduceMotion = useAppReducedMotion();

  return (
    <motion.div
      className={cn(className)}
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.6 }}
      animate={reduceMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
      transition={
        reduceMotion
          ? { duration: DUR_FAST, ease: EASE_SMOOTH, delay }
          : {
              scale: { type: "spring", stiffness, damping, delay },
              opacity: { duration: DUR_FAST, ease: EASE_SMOOTH, delay },
            }
      }
      {...props}
    >
      {children}
    </motion.div>
  );
}
