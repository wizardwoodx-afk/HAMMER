"use client";

import { motion } from "framer-motion";
import type { HTMLMotionProps, Variants } from "framer-motion";
import { cn } from "@/lib/utils";
import { DUR_SLOW, EASE_SNAPPY } from "./transition-tokens";
import { StaggerContext } from "./stagger";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   MessageEntrance — chat message entrance.
   The container settles (y 14→0, scale 0.985→1, EASE_SNAPPY, DUR_SLOW) while
   its children (avatar, name, content…) stagger in at 0.05s apart.
   Pair the children with <StaggerItem> — they inherit this component's
   variant clock and stagger under it.
   ========================================================================= */

type MessageEntranceBaseProps = Omit<
  HTMLMotionProps<"div">,
  "initial" | "animate" | "variants" | "transition"
>;

export interface MessageEntranceProps extends MessageEntranceBaseProps {
  /** Seconds before the entrance begins. */
  delay?: number;
  /** Edge the message arrives from. Defaults to "bottom" (rises into place). */
  from?: "top" | "bottom";
}

export function MessageEntrance({
  delay = 0,
  from = "bottom",
  className,
  children,
  ...props
}: MessageEntranceProps) {
  const reduceMotion = useAppReducedMotion();
  const y0 = from === "top" ? -14 : 14;

  const container: Variants = {
    hidden: reduceMotion ? { opacity: 0 } : { opacity: 0, y: y0, scale: 0.985 },
    visible: {
      opacity: 1,
      ...(reduceMotion ? {} : { y: 0, scale: 1 }),
      transition: {
        duration: DUR_SLOW,
        ease: EASE_SNAPPY,
        delay,
        staggerChildren: reduceMotion ? 0 : 0.05,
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
