"use client";

import { motion } from "framer-motion";
import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/** Pointy-top hexagon outlines in the shared 48-unit viewBox. */
const HEX_OUTER = "M24 4 L41.32 14 V34 L24 44 L6.68 34 V14 Z";
const HEX_INNER = "M24 14 L32.66 19 V29 L24 34 L15.34 29 V19 Z";
const CYCLE = 1.5;

/**
 * HexSpinnerLoader — a hairline hexagon with a bright arc racing around
 * its perimeter, ringed by a counter-rotating dashed inner hexagon.
 */
export function HexSpinnerLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];

  return (
    <LoaderStage name="hex spinner" size={size} speed={speed} {...rest}>
      <svg
        viewBox="0 0 48 48"
        className="block h-full w-full"
        aria-hidden="true"
      >
        {/* base hexagon */}
        <path
          d={HEX_OUTER}
          fill="none"
          className="stroke-border"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />

        {/* arc racing the perimeter */}
        {reduce ? (
          <path
            d={HEX_OUTER}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeDasharray="30 90"
            transform="rotate(60 24 24)"
          />
        ) : (
          <motion.path
            d={HEX_OUTER}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            style={{ pathLength: 0.25, pathSpacing: 0.75 }}
            animate={{ pathOffset: [0, 1] }}
            transition={{
              duration: CYCLE * mult,
              ease: "linear",
              repeat: Infinity,
            }}
          />
        )}

        {/* counter-rotating inner hexagon */}
        {reduce ? (
          <path
            d={HEX_INNER}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeDasharray="2.4 2.4"
            strokeLinejoin="round"
            opacity="0.5"
          />
        ) : (
          <motion.path
            d={HEX_INNER}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeDasharray="2.4 2.4"
            strokeLinejoin="round"
            opacity="0.5"
            animate={{ rotate: [0, -360] }}
            transition={{
              duration: 3.6 * mult,
              ease: "linear",
              repeat: Infinity,
            }}
          />
        )}
      </svg>
    </LoaderStage>
  );
}
