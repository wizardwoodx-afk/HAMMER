"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { motion, useSpring } from "framer-motion";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface MagneticWrapperProps {
  /** Pull strength — fraction of the (capped) pointer offset (default 0.25). */
  strength?: number;
  /** Activation distance from the wrapper center in px (default 80). */
  radius?: number;
  className?: string;
  children?: ReactNode;
}

/**
 * Magnetic proximity — children are gently pulled toward the cursor inside
 * `radius`, with an offset capped at `40px × strength`, and spring home on
 * exit. Pointer tracking is window-level, so the pull starts before hover.
 */
export function MagneticWrapper({ strength = 0.25, radius = 80, className, children }: MagneticWrapperProps) {
  const reduced = useAppReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const x = useSpring(0, { stiffness: 260, damping: 18 });
  const y = useSpring(0, { stiffness: 260, damping: 18 });

  useEffect(() => {
    if (reduced) return;
    const onMove = (event: PointerEvent) => {
      const el = ref.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const dx = event.clientX - (rect.left + rect.width / 2);
      const dy = event.clientY - (rect.top + rect.height / 2);
      const dist = Math.hypot(dx, dy);
      if (dist >= radius) {
        x.set(0);
        y.set(0);
        return;
      }
      const falloff = 1 - dist / radius;
      const capped = Math.min(dist, 40);
      const magnitude = capped * strength * falloff;
      const nx = dist === 0 ? 0 : dx / dist;
      const ny = dist === 0 ? 0 : dy / dist;
      x.set(nx * magnitude);
      y.set(ny * magnitude);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, [radius, strength, x, y, reduced]);

  return (
    <motion.div ref={ref} className={cn("relative inline-block", className)} style={{ x, y }}>
      {children}
    </motion.div>
  );
}
