"use client";

import { motion } from "framer-motion";
import type { HTMLMotionProps } from "framer-motion";
import { cn } from "@/lib/utils";
import { DUR_BASE, EASE_SWIFT } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   PanelCollapse — collapsible region with animated height.
   height: open ? "auto" : 0 + fade, overflow hidden the whole time.
   Use for: inspector drawers, accordions, advanced-option clusters.
   When collapsing, `visibility` flips to hidden after the height settles,
   so collapsed controls are correctly skipped by keyboard focus.
   ========================================================================= */

type PanelCollapseBaseProps = Omit<HTMLMotionProps<"div">, "initial" | "animate" | "transition">;

export interface PanelCollapseProps extends PanelCollapseBaseProps {
  /** Whether the region is expanded. */
  open: boolean;
  /** Collapse/expand duration in seconds. Defaults to DUR_BASE. */
  duration?: number;
}

export function PanelCollapse({
  open,
  duration = DUR_BASE,
  className,
  children,
  ...props
}: PanelCollapseProps) {
  const reduceMotion = useAppReducedMotion();

  return (
    <motion.div
      className={cn("overflow-hidden", className)}
      initial={false}
      animate={{
        height: open ? "auto" : 0,
        opacity: open ? 1 : 0,
        visibility: open ? "visible" : "hidden",
      }}
      // Reduced motion: the collapse snaps (duration 0) — no travel, no fade.
      transition={{ duration: reduceMotion ? 0 : duration, ease: EASE_SWIFT }}
      aria-hidden={!open}
      {...props}
    >
      {children}
    </motion.div>
  );
}
