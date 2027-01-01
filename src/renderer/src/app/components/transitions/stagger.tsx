"use client";

import { createContext, useContext } from "react";
import { motion } from "framer-motion";
import type { HTMLMotionProps, Variants } from "framer-motion";
import { cn } from "@/lib/utils";
import { DUR_BASE, EASE_SNAPPY } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   StaggerGroup + StaggerItem — orchestrated list entrances.
   The group owns the clock (stagger + initial delay); every direct motion
   child inherits it. Items slide y 12→0, fade, and optionally defocus in.
   Use for: grids, form sections, inspector field stacks.

   StaggerItem is self-sufficient outside a group (it falls back to running
   itself), but the stagger orchestration only applies inside a group.
   ========================================================================= */

type StaggerGroupBaseProps = Omit<HTMLMotionProps<"div">, "initial" | "animate" | "variants" | "transition">;

export interface StaggerGroupProps extends StaggerGroupBaseProps {
  /** Seconds between each child's start. Defaults to 0.06. */
  stagger?: number;
  /** Seconds before the first child starts. Defaults to 0. */
  delay?: number;
}

export interface StaggerItemProps
  extends Omit<HTMLMotionProps<"div">, "initial" | "animate" | "variants" | "transition"> {
  /** Entry blur radius in px. 0 disables. Defaults to 0. */
  blur?: number;
}

/**
 * True while a StaggerGroup (or equivalent orchestrator, e.g. MessageEntrance)
 * owns the variant clock — items inside inherit "hidden"/"visible" instead of
 * running themselves.
 */
export const StaggerContext = createContext(false);

export function StaggerGroup({
  stagger = 0.06,
  delay = 0,
  className,
  children,
  ...props
}: StaggerGroupProps) {
  const reduceMotion = useAppReducedMotion();

  const container: Variants = {
    hidden: {},
    visible: {
      transition: {
        staggerChildren: reduceMotion ? 0 : stagger,
        delayChildren: reduceMotion ? 0 : delay,
      },
    },
  };

  return (
    <StaggerContext.Provider value={true}>
      <motion.div
        className={cn(className)}
        variants={container}
        initial="hidden"
        animate="visible"
        {...props}
      >
        {children}
      </motion.div>
    </StaggerContext.Provider>
  );
}

export function StaggerItem({ blur = 0, className, children, ...props }: StaggerItemProps) {
  const reduceMotion = useAppReducedMotion();
  const inGroup = useContext(StaggerContext);

  const item: Variants = {
    hidden: reduceMotion
      ? { opacity: 0 }
      : { opacity: 0, y: 12, ...(blur > 0 ? { filter: `blur(${blur}px)` } : {}) },
    visible: reduceMotion
      ? { opacity: 1 }
      : {
          opacity: 1,
          y: 0,
          ...(blur > 0 ? { filter: "blur(0px)" } : {}),
          transition: { duration: DUR_BASE, ease: EASE_SNAPPY },
        },
  };

  // Inside a group the variant state is inherited (so the clock rules).
  // Standalone, the item runs itself so it never hangs in "hidden".
  const solo = !inGroup ? ({ initial: "hidden", animate: "visible" } as const) : {};

  return (
    <motion.div className={cn(className)} variants={item} {...solo} {...props}>
      {children}
    </motion.div>
  );
}
