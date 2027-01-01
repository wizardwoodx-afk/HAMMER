"use client";

import { motion } from "framer-motion";
import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/** Orthogonal circuit trace with rounded corners (48-unit viewBox). */
const TRACE =
  "M5 34 H13 Q16 34 16 31 V23 Q16 20 19 20 H27 Q30 20 30 23 V31 Q30 34 33 34 H43";

/** Nodes sitting on the trace: position + normalized distance along it. */
const NODES: Array<{
  cx: number;
  cy: number;
  at: number;
  active?: boolean;
}> = [
  { cx: 7, cy: 34, at: 0.03 },
  { cx: 23, cy: 20, at: 0.42 },
  { cx: 41, cy: 34, at: 0.84, active: true },
];

const CYCLE = 2.2;

/**
 * CircuitLoader — an engineering trace carrying a bright dash pulse;
 * nodes blink as the pulse passes, the terminal node stays lit and glows.
 */
export function CircuitLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];

  /** Blink window for a node at normalized position `at`. */
  const windowAt = (at: number) => ({
    times: [0, Math.max(0, at - 0.08), at, Math.min(1, at + 0.08), 1],
  });

  return (
    <LoaderStage name="circuit" size={size} speed={speed} {...rest}>
      <svg
        viewBox="0 0 48 48"
        className="block h-full w-full"
        aria-hidden="true"
      >
        {/* base trace */}
        <path
          d={TRACE}
          fill="none"
          className="stroke-border"
          strokeWidth="2"
          strokeLinejoin="round"
        />

        {NODES.map(({ cx, cy, at, active }) => {
          const idle = active ? 0.55 : 0.35;
          if (reduce) {
            return (
              <g key={cx}>
                {active ? (
                  <circle cx={cx} cy={cy} r="4.6" fill="currentColor" opacity="0.3" />
                ) : null}
                <circle cx={cx} cy={cy} r={active ? 2.3 : 1.9} fill="currentColor" opacity={idle} />
              </g>
            );
          }
          return (
            <g key={cx}>
              {active ? (
                <motion.circle
                  cx={cx}
                  cy={cy}
                  r="4.6"
                  fill="currentColor"
                  animate={{ opacity: [0.08, 0.08, 0.45, 0.08, 0.08] }}
                  transition={{
                    duration: CYCLE * mult,
                    ...windowAt(at),
                    ease: "linear",
                    repeat: Infinity,
                  }}
                />
              ) : null}
              <motion.circle
                cx={cx}
                cy={cy}
                r={active ? 2.3 : 1.9}
                fill="currentColor"
                animate={{ opacity: [idle, idle, 1, idle, idle] }}
                transition={{
                  duration: CYCLE * mult,
                  ...windowAt(at),
                  ease: "linear",
                  repeat: Infinity,
                }}
              />
            </g>
          );
        })}

        {/* traveling pulse */}
        {reduce ? (
          <circle
            cx="23"
            cy="20"
            r="2.2"
            fill="currentColor"
            className="animate-pulse-dot"
          />
        ) : (
          <motion.path
            d={TRACE}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            style={{ pathLength: 0.18, pathSpacing: 0.82 }}
            animate={{ pathOffset: [0, 1] }}
            transition={{
              duration: CYCLE * mult,
              ease: "linear",
              repeat: Infinity,
            }}
          />
        )}
      </svg>
    </LoaderStage>
  );
}
