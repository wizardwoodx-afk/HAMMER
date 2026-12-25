"use client";

import { AnimatePresence, motion } from "framer-motion";
import { CheckCircle2, Circle, Loader2, XCircle } from '@/components/ui/icons';
import type { LucideIcon } from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import { EASE_SMOOTH, SPRING_BOUNCY } from "./transition-tokens";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   StatusMorph — animated status icon.
   Crossfades between lucide glyphs (Circle / Loader2 / CheckCircle2 / XCircle)
   with a color morph and a SPRING_BOUNCY scale pop. The running state keeps
   its spin (an essential state signal, preserved under reduced motion) but
   drops the pulse and the scale morph.
   ========================================================================= */

export type TStatus = "idle" | "running" | "done" | "error";

interface StatusConfig {
  Icon: LucideIcon;
  tone: string;
  spin: boolean;
}

const STATUS_CONFIG: Record<TStatus, StatusConfig> = {
  idle: { Icon: Circle, tone: "text-muted-foreground", spin: false },
  running: { Icon: Loader2, tone: "text-primary", spin: true },
  done: { Icon: CheckCircle2, tone: "text-success", spin: false },
  error: { Icon: XCircle, tone: "text-destructive", spin: false },
};

export interface StatusMorphProps {
  status: TStatus;
  /** Glyph size in px. Defaults to 16. */
  size?: number;
  className?: string;
}

export function StatusMorph({ status, size = 16, className }: StatusMorphProps) {
  const reduceMotion = useAppReducedMotion();
  const { Icon, tone, spin } = STATUS_CONFIG[status];

  return (
    <span className={cn("inline-flex items-center justify-center", className)} role="img" aria-label={status}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={status}
          className="inline-flex"
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.5 }}
          animate={reduceMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.5 }}
          transition={SPRING_BOUNCY}
        >
          {spin ? (
            <motion.span
              className="inline-flex"
              animate={{ opacity: [1, 0.55, 1] }}
              transition={{ duration: 1.4, repeat: Infinity, ease: EASE_SMOOTH }}
            >
              <Icon className={cn(tone, "animate-spin")} size={size} aria-hidden="true" />
            </motion.span>
          ) : (
            <Icon className={tone} size={size} aria-hidden="true" />
          )}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
