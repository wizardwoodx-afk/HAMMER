"use client";

import type { ReactNode } from "react";
import { useRef } from "react";
import { motion, useMotionValue, useSpring, useTransform } from "framer-motion";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface TiltCardProps {
  /** Max tilt in degrees on each axis (default 7). */
  maxDeg?: number;
  /** Render the pointer-tracked glare sweep (default true). */
  glare?: boolean;
  className?: string;
  children?: ReactNode;
}

/**
 * 3D tilt card — 800px perspective wrapper, spring-driven rotateX/rotateY
 * from the pointer, with a foreground-tinted glare sweep. Springs home on
 * pointer leave.
 */
export function TiltCard({ maxDeg = 7, glare = true, className, children }: TiltCardProps) {
  const reduced = useAppReducedMotion();
  const rotateX = useSpring(0, { stiffness: 180, damping: 20 });
  const rotateY = useSpring(0, { stiffness: 180, damping: 20 });
  const glareX = useMotionValue(50);
  const glareY = useMotionValue(50);
  const glareXs = useSpring(glareX, { stiffness: 200, damping: 24 });
  const glareYs = useSpring(glareY, { stiffness: 200, damping: 24 });
  const glareOpacity = useSpring(0, { stiffness: 160, damping: 22 });

  const glareBackground = useTransform<number, string>(
    [glareXs, glareYs],
    ([lx, ly]) =>
      `radial-gradient(420px circle at ${lx}% ${ly}%, color-mix(in oklch, var(--foreground) 9%, transparent), transparent 70%)`,
  );

  const handleMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = (event.clientX - rect.left) / rect.width;
    const py = (event.clientY - rect.top) / rect.height;
    rotateY.set((px - 0.5) * 2 * maxDeg);
    rotateX.set(-(py - 0.5) * 2 * maxDeg);
    glareX.set(px * 100);
    glareY.set(py * 100);
    glareOpacity.set(1);
  };
  const handleLeave = () => {
    rotateX.set(0);
    rotateY.set(0);
    glareOpacity.set(0);
  };
  // Ref keeps the card addressable for future focus-driven tilt hooks.
  const ref = useRef<HTMLDivElement>(null);

  return (
    <div className={cn("[perspective:800px]", className)}>
      <motion.div
        ref={ref}
        className="panel-surface relative overflow-hidden"
        style={{ rotateX: reduced ? 0 : rotateX, rotateY: reduced ? 0 : rotateY }}
        onPointerMove={reduced ? undefined : handleMove}
        onPointerLeave={reduced ? undefined : handleLeave}
      >
        {children}
        {glare && !reduced && (
          <motion.div
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-[inherit]"
            style={{ background: glareBackground, opacity: glareOpacity }}
          />
        )}
      </motion.div>
    </div>
  );
}
