"use client";

import { useEffect } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { DUR_BASE, EASE_SMOOTH, SPRING_SOFT } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   DrawerSlide — in-app drawer (not route navigation).
   A scrim (bg-background/60 backdrop-blur-sm) fades in; the panel springs
   in from the chosen edge (100%→0, SPRING_SOFT). Scrim click and Escape
   call onClose. Render it anywhere — it positions itself fixed.
   ========================================================================= */

export type DrawerSide = "left" | "right" | "bottom";

export interface DrawerSlideProps {
  /** Whether the drawer is presented. */
  open: boolean;
  /** Edge the panel arrives from. Defaults to "right". */
  side?: DrawerSide;
  /** Called on scrim click or Escape. */
  onClose?: () => void;
  children: React.ReactNode;
}

const HIDDEN_XY: Record<DrawerSide, { x?: string; y?: string }> = {
  left: { x: "-100%" },
  right: { x: "100%" },
  bottom: { y: "100%" },
};

export function DrawerSlide({ open, side = "right", onClose, children }: DrawerSlideProps) {
  const reduceMotion = useAppReducedMotion();

  useEffect(() => {
    if (!open || !onClose) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, onClose]);

  const hidden = HIDDEN_XY[side];

  return (
    <AnimatePresence>
      {open ? (
        <>
          <motion.div
            key="scrim"
            className="fixed inset-0 z-40 bg-background/60 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: DUR_BASE, ease: EASE_SMOOTH }}
            onClick={onClose}
            aria-hidden="true"
          />
          <motion.div
            key="panel"
            role="dialog"
            aria-modal="true"
            className={cn(
              "fixed z-50 border-border bg-card",
              side === "bottom"
                ? "inset-x-0 bottom-0 max-h-[70vh] rounded-t-lg border-t"
                : "inset-y-0 w-80 max-w-[85vw]",
              side === "left" ? "left-0 border-r" : "",
              side === "right" ? "right-0 border-l" : ""
            )}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 1, ...hidden }}
            animate={reduceMotion ? { opacity: 1 } : { opacity: 1, x: 0, y: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 1, ...hidden }}
            transition={reduceMotion ? { duration: DUR_BASE, ease: EASE_SMOOTH } : SPRING_SOFT}
          >
            {children}
          </motion.div>
        </>
      ) : null}
    </AnimatePresence>
  );
}
