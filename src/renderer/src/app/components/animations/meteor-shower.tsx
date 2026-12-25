"use client";

import { useMemo } from "react";


import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface MeteorShowerProps {
  /** Number of simultaneous streaks. */
  count?: number;
  className?: string;
}

/** Deterministic PRNG so streak placement is stable across renders. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Meteor {
  id: number;
  left: string;
  top: string;
  delay: string;
  duration: string;
  opacity: number;
}

/**
 * Falling gradient streaks riding the global `meteor-fall` keyframes.
 * Placement, delay and duration are seeded — no hydration jitter.
 */
export function MeteorShower({ count = 4, className }: MeteorShowerProps) {
  const reduced = useAppReducedMotion();

  const meteors = useMemo<Meteor[]>(() => {
    const rand = mulberry32(0x6b1d);
    return Array.from({ length: Math.max(1, count) }, (_, id) => ({
      id,
      left: `${(rand() * 96).toFixed(1)}%`,
      top: `${(-12 + rand() * 42).toFixed(1)}%`,
      delay: `${(rand() * 5).toFixed(2)}s`,
      duration: `${(2.4 + rand() * 1.8).toFixed(2)}s`,
      opacity: 0.45 + rand() * 0.5,
    }));
  }, [count]);

  const visible = reduced ? meteors.slice(0, 2) : meteors;

  return (
    <div aria-hidden className={cn("pointer-events-none absolute inset-0 overflow-hidden", className)}>
      {visible.map((meteor) => (
        <span
          key={meteor.id}
          className={cn("absolute h-[70px] w-px", !reduced && "animate-meteor-fall")}
          style={{
            left: meteor.left,
            top: meteor.top,
            opacity: meteor.opacity,
            background: "linear-gradient(to bottom, var(--primary), transparent)",
            ...(reduced
              ? { transform: "rotate(215deg)" }
              : { animationDelay: meteor.delay, animationDuration: meteor.duration }),
          }}
        />
      ))}
    </div>
  );
}
