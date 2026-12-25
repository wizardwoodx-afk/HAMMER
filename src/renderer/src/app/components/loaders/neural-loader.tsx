"use client";

import { motion } from "framer-motion";
import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/** Mesh layout: two input nodes, one center hub, two output nodes. */
const NODES = {
  left: [
    { x: 9, y: 16 },
    { x: 9, y: 32 },
  ],
  center: { x: 24, y: 24 },
  right: [
    { x: 39, y: 16 },
    { x: 39, y: 32 },
  ],
} as const;

/** Pulses: travel windows on a shared cycle + their [x,y] endpoints. */
const PULSES = [
  { from: [9, 16], to: [24, 24], window: [0.05, 0.35] },
  { from: [9, 32], to: [24, 24], window: [0.3, 0.6] },
  { from: [24, 24], to: [39, 16], window: [0.4, 0.7] },
  { from: [24, 24], to: [39, 32], window: [0.65, 0.95] },
] as const;

const CYCLE = 2.1;

/**
 * NeuralLoader — a five-node mesh; bright signal dots travel left→right
 * through the hub, which flares the moment a pulse arrives.
 */
export function NeuralLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];

  const lines: Array<[point: [number, number], point: [number, number]]> = [
    ...NODES.left.map(
      (n) => [[n.x, n.y], [NODES.center.x, NODES.center.y]] as [[number, number], [number, number]]
    ),
    ...NODES.right.map(
      (n) => [[NODES.center.x, NODES.center.y], [n.x, n.y]] as [[number, number], [number, number]]
    ),
  ];

  return (
    <LoaderStage name="neural" size={size} speed={speed} {...rest}>
      <svg
        viewBox="0 0 48 48"
        className="block h-full w-full"
        aria-hidden="true"
      >
        {/* connections */}
        {lines.map(([a, b], i) => (
          <line
            key={i}
            x1={a[0]}
            y1={a[1]}
            x2={b[0]}
            y2={b[1]}
            stroke="currentColor"
            strokeWidth="1"
            opacity="0.18"
          />
        ))}

        {/* center glow + hub */}
        {reduce ? (
          <circle cx="24" cy="24" r="5.5" fill="currentColor" opacity="0.18" />
        ) : (
          <motion.circle
            cx="24"
            cy="24"
            r="5.5"
            fill="currentColor"
            animate={{
              opacity: [0.1, 0.1, 0.42, 0.14, 0.42, 0.1],
            }}
            transition={{
              duration: CYCLE * mult,
              times: [0, 0.3, 0.37, 0.55, 0.62, 1],
              ease: "linear",
              repeat: Infinity,
            }}
          />
        )}
        <circle cx="24" cy="24" r="2.5" fill="currentColor" />

        {/* side nodes */}
        {[...NODES.left, ...NODES.right].map((n, i) => (
          <circle
            key={i}
            cx={n.x}
            cy={n.y}
            r="2"
            className="fill-card"
            stroke="currentColor"
            strokeWidth="1.2"
          />
        ))}

        {/* traveling pulses */}
        {PULSES.map((p, i) => {
          const [a, b] = p.window;
          const [x0, y0] = p.from;
          const [x1, y1] = p.to;
          if (reduce) {
            return (
              <circle
                key={i}
                cx={(x0 + x1) / 2}
                cy={(y0 + y1) / 2}
                r="1.7"
                fill="currentColor"
                opacity={0.35 + 0.15 * i}
              />
            );
          }
          return (
            <motion.circle
              key={i}
              cx={0}
              cy={0}
              r="1.7"
              fill="currentColor"
              animate={{
                x: [x0, x0, x1, x1],
                y: [y0, y0, y1, y1],
                opacity: [0, 0, 1, 1, 0, 0],
              }}
              transition={{
                duration: CYCLE * mult,
                x: { times: [0, a, b, 1] },
                y: { times: [0, a, b, 1] },
                opacity: { times: [0, a, a + 0.05, b - 0.05, b, 1] },
                ease: "linear",
                repeat: Infinity,
              }}
            />
          );
        })}
      </svg>
    </LoaderStage>
  );
}
