"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { animate, motion, useInView, useMotionValue } from "framer-motion";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface MarqueeProps {
  /** Seconds for one full copy of the row to scroll past (default 22). */
  speedSec?: number;
  /** Pause the loop while hovered (default true). */
  pauseOnHover?: boolean;
  className?: string;
  children?: ReactNode;
}

/**
 * Infinite horizontal ticker — content duplicated 2x and translated exactly
 * one copy width in a seamless linear loop. Edge-faded on both sides; pauses
 * on hover and while offscreen.
 */
export function Marquee({ speedSec = 22, pauseOnHover = true, className, children }: MarqueeProps) {
  const reduced = useAppReducedMotion();
  const containerRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<ReturnType<typeof animate> | null>(null);
  const hoverRef = useRef(false);
  const inView = useInView(containerRef, { amount: 0.2 });
  const x = useMotionValue(0);
  const [half, setHalf] = useState(0);

  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const measure = () => setHalf(row.offsetWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (reduced || !half) return;
    const controls = animate(x, [0, -half], {
      duration: speedSec,
      ease: "linear",
      repeat: Infinity,
      repeatType: "loop",
    });
    controlsRef.current = controls;
    if (!inView || hoverRef.current) controls.pause();
    return () => {
      controlsRef.current = null;
      controls.stop();
    };
  }, [half, speedSec, x, reduced, inView]);

  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) return;
    if (!inView || hoverRef.current) controls.pause();
    else controls.play();
  }, [inView]);

  const handleEnter = () => {
    if (!pauseOnHover) return;
    hoverRef.current = true;
    controlsRef.current?.pause();
  };
  const handleLeave = () => {
    if (!pauseOnHover) return;
    hoverRef.current = false;
    if (inView) controlsRef.current?.play();
  };

  return (
    <div
      ref={containerRef}
      className={cn("relative overflow-hidden", className)}
      style={{
        WebkitMask:
          "linear-gradient(to right, transparent, black 32px), linear-gradient(to left, transparent, black 32px)",
        WebkitMaskComposite: "source-in",
        mask: "linear-gradient(to right, transparent, black 32px), linear-gradient(to left, transparent, black 32px)",
        maskComposite: "intersect",
      }}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
    >
      <motion.div className="flex w-max" style={{ x }}>
        <div ref={rowRef} className="flex w-max items-center">
          {children}
        </div>
        <div aria-hidden className="flex w-max items-center">
          {children}
        </div>
      </motion.div>
    </div>
  );
}
