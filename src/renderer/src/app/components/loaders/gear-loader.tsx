"use client";

import { motion } from "framer-motion";
import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/** Draw a stroke gear outline: symmetric trapezoid teeth on a root circle. */
function gearPath(
  cx: number,
  cy: number,
  teeth: number,
  rTip: number,
  rRoot: number,
): string {
  const step = (Math.PI * 2) / teeth;
  const pt = (r: number, a: number) =>
    `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
  let d = "";
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    d += `${i === 0 ? "M" : "L"} ${pt(rRoot, a - step * 0.21)} L ${pt(
      rTip,
      a - step * 0.1,
    )} L ${pt(rTip, a + step * 0.1)} L ${pt(rRoot, a + step * 0.21)} `;
  }
  return `${d}Z`;
}

/** Meshed pair: equal module, 12:8 ratio, centers one pitch-distance apart. */
const BIG = { d: gearPath(16.5, 16.5, 12, 14.35, 10.85), hub: 3.2 };
const SMALL = { d: gearPath(31.35, 31.35, 8, 10.15, 6.65), hub: 2.5 };
const CYCLE = 7;

/**
 * GearLoader — two stroke-precise gears interlocked along a 45° axis,
 * counter-rotating at their exact 1.5:1 mesh ratio.
 */
export function GearLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];

  return (
    <LoaderStage name="gear" size={size} speed={speed} {...rest}>
      <svg
        viewBox="0 0 48 48"
        className="block h-full w-full"
        aria-hidden="true"
      >
        {reduce ? (
          <>
            <path
              d={BIG.d}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinejoin="round"
              transform="rotate(15 16.5 16.5)"
            />
            <path
              d={SMALL.d}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinejoin="round"
              opacity="0.75"
              transform="rotate(22.5 31.35 31.35)"
            />
          </>
        ) : (
          <>
            <motion.path
              d={BIG.d}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinejoin="round"
              animate={{ rotate: [15, 375] }}
              transition={{
                duration: CYCLE * mult,
                ease: "linear",
                repeat: Infinity,
              }}
            />
            <motion.path
              d={SMALL.d}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinejoin="round"
              opacity="0.75"
              animate={{ rotate: [22.5, -517.5] }}
              transition={{
                duration: CYCLE * mult,
                ease: "linear",
                repeat: Infinity,
              }}
            />
          </>
        )}
        {/* hubs sit on the axle — rotation-invariant */}
        <circle cx="16.5" cy="16.5" r={BIG.hub} fill="none" stroke="currentColor" strokeWidth="1.4" />
        <circle
          cx="31.35"
          cy="31.35"
          r={SMALL.hub}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          opacity="0.75"
        />
        <circle cx="16.5" cy="16.5" r="1" fill="currentColor" />
        <circle cx="31.35" cy="31.35" r="0.8" fill="currentColor" opacity="0.75" />
      </svg>
    </LoaderStage>
  );
}
