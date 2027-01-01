"use client";

import { createContext, useContext } from "react";
import { motion } from "framer-motion";
import type { HTMLMotionProps, Variants } from "framer-motion";
import { cn } from "@/lib/utils";
import { DUR_SLOW, EASE_SNAPPY } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   StaggerCascade + CascadeItem — the deliberate cascade.
   ----------------------------------------------------------------------------
   The StaggerGroup's ceremonial cousin: a preset container variant with a
   slower per-item clock (DUR_SLOW), longer stagger (0.07), and items that
   rise, fade, and scale home at once — a curtain of content settling into
   place, top to bottom. Five children or more is where it earns its name.

   CascadeItem is self-sufficient outside a cascade (it runs itself), but
   the cascade clock only rules inside one.
   ========================================================================= */

type StaggerCascadeBaseProps = Omit<
  HTMLMotionProps<"div">,
  "initial" | "animate" | "variants" | "transition"
>;

export interface StaggerCascadeProps extends StaggerCascadeBaseProps {
  /** Seconds between each child's start. Default 0.07. */
  stagger?: number;
  /** Seconds before the first child starts. Default 0. */
  delay?: number;
  children?: React.ReactNode;
}

export interface CascadeItemProps
  extends Omit<HTMLMotionProps<"div">, "initial" | "animate" | "variants" | "transition"> {
  children?: React.ReactNode;
}

/**
 * True while a StaggerCascade owns the clock — items inside inherit
 * "hidden"/"visible" instead of running themselves.
 */
export const CascadeContext = createContext(false);

export function StaggerCascade({
  stagger = 0.07,
  delay = 0,
  className,
  children,
  ...props
}: StaggerCascadeProps) {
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
    <CascadeContext.Provider value={true}>
      <motion.div
        className={cn(className)}
        variants={container}
        initial="hidden"
        animate="visible"
        {...props}
      >
        {children}
      </motion.div>
    </CascadeContext.Provider>
  );
}

export function CascadeItem({ className, children, ...props }: CascadeItemProps) {
  const reduceMotion = useAppReducedMotion();
  const inCascade = useContext(CascadeContext);

  const item: Variants = {
    hidden: reduceMotion ? { opacity: 0 } : { opacity: 0, y: 18, scale: 0.98 },
    visible: reduceMotion
      ? { opacity: 1 }
      : {
          opacity: 1,
          y: 0,
          scale: 1,
          transition: { duration: DUR_SLOW, ease: EASE_SNAPPY },
        },
  };

  /* inside a cascade the variant state is inherited (the clock rules);
     standalone, the item runs itself so it never hangs in "hidden" */
  const solo = !inCascade ? ({ initial: "hidden", animate: "visible" } as const) : {};

  return (
    <motion.div className={cn(className)} variants={item} {...solo} {...props}>
      {children}
    </motion.div>
  );
}
