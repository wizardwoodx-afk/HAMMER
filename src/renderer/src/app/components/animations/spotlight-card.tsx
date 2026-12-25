"use client";

import type { ComponentProps } from "react";
import { useState } from "react";
import { motion, useMotionValue, useSpring, useTransform } from "framer-motion";

import { cn } from "@/lib/utils";

export interface SpotlightCardProps extends ComponentProps<"div"> {
  /** Radial highlight diameter in px (default 180). */
  glowSize?: number;
}

/**
 * Panel card with a mouse-tracked spring spotlight and a border that warms to
 * primary on hover. All standard div props pass through.
 */
export function SpotlightCard({
  className,
  children,
  glowSize = 180,
  onMouseMove: onUserMouseMove,
  onMouseLeave: onUserMouseLeave,
  ...props
}: SpotlightCardProps) {
  const [hovered, setHovered] = useState(false);
  const mx = useMotionValue(-glowSize);
  const my = useMotionValue(-glowSize);
  const sx = useSpring(mx, { stiffness: 220, damping: 26 });
  const sy = useSpring(my, { stiffness: 220, damping: 26 });

  const spotlight = useTransform<number, string>(
    [sx, sy],
    ([lx, ly]) => `radial-gradient(${glowSize}px circle at ${lx}px ${ly}px, var(--accent-glow), transparent)`,
  );

  return (
    <div
      className={cn("panel-surface relative overflow-hidden", className)}
      style={{
        borderColor: hovered ? "color-mix(in oklch, var(--primary) 25%, transparent)" : undefined,
        transition: "border-color 240ms var(--ease-smooth)",
      }}
      onMouseMove={(event) => {
        setHovered(true);
        const rect = event.currentTarget.getBoundingClientRect();
        mx.set(event.clientX - rect.left);
        my.set(event.clientY - rect.top);
        onUserMouseMove?.(event);
      }}
      onMouseLeave={(event) => {
        setHovered(false);
        onUserMouseLeave?.(event);
      }}
      {...props}
    >
      {children}
      <motion.div
        aria-hidden
        className="pointer-events-none absolute inset-0 rounded-[inherit]"
        style={{ background: spotlight }}
        initial={false}
        animate={{ opacity: hovered ? 1 : 0 }}
        transition={{ duration: 0.35, ease: "easeOut" }}
      />
    </div>
  );
}
