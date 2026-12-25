"use client";

import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { SPRING_SOFT } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   MorphPill — the active-tab indicator.
   Render one inside each tab trigger's active state, all sharing the same
   layoutId: framer-motion morphs position + width between them. The parent
   tab bar MUST be wrapped in <LayoutGroup> and supply the group's layoutId.
   Sits absolutely behind the trigger content; triggers need `relative`.
   ========================================================================= */

export interface MorphPillProps {
  /** Shared layout id within a <LayoutGroup>. */
  layoutId: string;
  className?: string;
  /** primary: molten amber wash + hairline ring. muted: neutral fill. */
  tone?: "primary" | "muted";
}

export function MorphPill({ layoutId, className, tone = "primary" }: MorphPillProps) {
  const reduceMotion = useAppReducedMotion();

  return (
    <motion.span
      layoutId={layoutId}
      className={cn(
        "pointer-events-none absolute inset-0 rounded-md",
        tone === "primary" ? "bg-primary/15 border border-primary/30" : "bg-muted",
        className
      )}
      transition={reduceMotion ? { duration: 0 } : SPRING_SOFT}
      aria-hidden="true"
    />
  );
}
