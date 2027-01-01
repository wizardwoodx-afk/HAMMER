"use client";

import { AnimatePresence, motion } from "framer-motion";
import type { HTMLMotionProps } from "framer-motion";
import { cn } from "@/lib/utils";
import { DUR_BASE, EASE_SWIFT } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   SharedAxisX — the Material shared-axis swap, on the x-axis.
   ----------------------------------------------------------------------------
   Change `swapKey` and the old content exits against the travel while the
   new content enters from behind it — both moving the same direction like a
   conveyor. `direction` flips the axis: forward pushes left (enter right,
   exit left), backward pushes right. Tokens only. Use for: wizard panes,
   paginated detail, sibling navigation.
   ========================================================================= */

type SharedAxisXBaseProps = Omit<
  HTMLMotionProps<"div">,
  "initial" | "animate" | "exit" | "transition" | "variants" | "children"
>;

export interface SharedAxisXProps extends SharedAxisXBaseProps {
  /** Change this value to swap the content along the axis. */
  swapKey: string | number;
  /** Forward pushes content left (new enters from the right). Default "forward". */
  direction?: "forward" | "backward";
  /** Travel distance in px. Default 28. */
  distance?: number;
  children: React.ReactNode;
}

export function SharedAxisX({
  swapKey,
  direction = "forward",
  distance = 28,
  className,
  children,
  ...props
}: SharedAxisXProps) {
  const reduceMotion = useAppReducedMotion();
  const sign = direction === "forward" ? 1 : -1;

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={swapKey}
        className={cn(className)}
        initial={
          reduceMotion ? { opacity: 0 } : { opacity: 0, x: sign * distance }
        }
        animate={reduceMotion ? { opacity: 1 } : { opacity: 1, x: 0 }}
        exit={reduceMotion ? { opacity: 0 } : { opacity: 0, x: -sign * distance }}
        transition={{ duration: DUR_BASE, ease: EASE_SWIFT }}
        {...props}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}
