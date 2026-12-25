"use client";

import { useMemo, useRef } from "react";
import { useInView } from "framer-motion";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface FlickeringCellsProps {
  className?: string;
}

const COLS = 24;
const ROWS = 14;

/** Deterministic PRNG so cell timing is stable across renders. */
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

interface Cell {
  id: number;
  delay: string;
  duration: string;
}

/**
 * The "thinking" ambience — a 24×14 lattice of cells flickering out of phase
 * on pure CSS (no per-frame JS). Each cell carries `bg-primary` pre-diluted
 * via color-mix so the global flicker keyframes resolve to ~0–0.35 presence.
 * Cells only render while in view; edges are masked with `.fade-edges-y`.
 */
export function FlickeringCells({ className }: FlickeringCellsProps) {
  const reduced = useAppReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { amount: 0.1 });

  const cells = useMemo<Cell[]>(() => {
    const rand = mulberry32(0xf11c);
    return Array.from({ length: COLS * ROWS }, (_, id) => ({
      id,
      delay: `${(rand() * 4).toFixed(2)}s`,
      duration: `${(2.6 + rand() * 2.8).toFixed(2)}s`,
    }));
  }, []);

  const renderCells = reduced || inView;
  const staticCells = reduced ? cells.filter((cell) => cell.id % 9 === 0) : cells;

  return (
    <div
      ref={ref}
      aria-hidden
      className={cn("fade-edges-y pointer-events-none absolute inset-0 overflow-hidden", className)}
      style={{
        display: "grid",
        gridTemplateColumns: `repeat(${COLS}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${ROWS}, minmax(0, 1fr))`,
      }}
    >
      {renderCells &&
        staticCells.map((cell) => (
          <span
            key={cell.id}
            className={cn(inView && !reduced && "animate-flicker")}
            style={{
              backgroundColor: "color-mix(in oklch, var(--primary) 30%, transparent)",
              animationDelay: cell.delay,
              animationDuration: cell.duration,
            }}
          />
        ))}
    </div>
  );
}
