"use client";

import { cn } from "@/lib/utils";

/* ============================================================================
   SELFIMPULSE — Brand
   A 3x3 grid of dots: the company. One dot carries the accent — the one
   agent you talk to. Scales from a 20px favicon mark to a 40px rail glyph.
   ========================================================================= */

export function SelfImpulseMark({
  className,
  size = 24,
  showAccent = true,
}: {
  className?: string;
  size?: number;
  showAccent?: boolean;
}) {
  const dots = [
    [0, 0],
    [1, 0],
    [2, 0],
    [0, 1],
    [1, 1],
    [2, 1],
    [0, 2],
    [1, 2],
    [2, 2],
  ];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {dots.map(([cx, cy], i) => {
        const isAccent = showAccent && i === 4;
        return (
          <rect
            key={`${cx}-${cy}`}
            x={2 + cx * 8}
            y={2 + cy * 8}
            width={4.5}
            height={4.5}
            rx={2.25}
            fill={isAccent ? "var(--ring)" : "currentColor"}
            opacity={isAccent ? 1 : 0.78 - (Math.abs(cx - 1) + Math.abs(cy - 1)) * 0.14}
          />
        );
      })}
    </svg>
  );
}

export function SelfImpulseWordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <SelfImpulseMark size={18} />
      <span className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
        Self<span className="text-muted-foreground">Impulse</span>
      </span>
    </span>
  );
}
