"use client";

import { useId } from "react";
import { motion } from "framer-motion";
import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/** Orbit radii in the shared 48-unit viewBox. */
const OUTER_R = 19.5;
const INNER_R = 13;

/**
 * OrbitalLoader — a glowing core with two satellites on counter-rotating
 * orbits, each dragging a gradient motion-trail behind it.
 */
export function OrbitalLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const uid = useId().replace(/:/g, "");

  return (
    <LoaderStage name="orbital" size={size} speed={speed} {...rest}>
      <svg
        viewBox="0 0 48 48"
        className="block h-full w-full"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id={`core-${uid}`}>
            <stop offset="0%" stopColor="currentColor" stopOpacity={0.45} />
            <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
          </radialGradient>
          <linearGradient
            id={`trail-o-${uid}`}
            gradientUnits="userSpaceOnUse"
            x1="8.03"
            y1="12.82"
            x2="24"
            y2="4.5"
          >
            <stop offset="0%" stopColor="currentColor" stopOpacity={0} />
            <stop offset="100%" stopColor="currentColor" stopOpacity={0.85} />
          </linearGradient>
          <linearGradient
            id={`trail-i-${uid}`}
            gradientUnits="userSpaceOnUse"
            x1="14.04"
            y1="15.64"
            x2="24"
            y2="11"
          >
            <stop offset="0%" stopColor="currentColor" stopOpacity={0} />
            <stop offset="100%" stopColor="currentColor" stopOpacity={0.85} />
          </linearGradient>
        </defs>

        {/* molten core */}
        <circle cx="24" cy="24" r="8" fill={`url(#core-${uid})`} />
        <circle
          cx="24"
          cy="24"
          r="2.8"
          fill="currentColor"
          className={reduce ? "animate-pulse-dot" : undefined}
        />

        {reduce ? (
          <>
            {/* parked satellites — static, legible */}
            <circle
              cx="24"
              cy="24"
              r={OUTER_R}
              fill="none"
              stroke="currentColor"
              strokeWidth="1"
              opacity="0.14"
            />
            <circle cx="24" cy="4.5" r="1.9" fill="currentColor" />
            <g transform="rotate(180 24 24)">
              <circle
                cx="24"
                cy="24"
                r={INNER_R}
                fill="none"
                stroke="currentColor"
                strokeWidth="1"
                opacity="0.14"
              />
              <circle cx="24" cy="11" r="1.5" fill="currentColor" />
            </g>
          </>
        ) : (
          <>
            {/* outer orbit — clockwise */}
            <motion.g
              animate={{ rotate: 360 }}
              transition={{
                duration: 2.6 * mult,
                ease: "linear",
                repeat: Infinity,
              }}
            >
              <circle cx="24" cy="24" r="21.5" fill="none" stroke="none" />
              <circle
                cx="24"
                cy="24"
                r={OUTER_R}
                fill="none"
                stroke="currentColor"
                strokeWidth="1"
                opacity="0.14"
              />
              <path
                d="M 8.03 12.82 A 19.5 19.5 0 0 1 24 4.5"
                fill="none"
                stroke={`url(#trail-o-${uid})`}
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <circle cx="24" cy="4.5" r="1.9" fill="currentColor" />
            </motion.g>

            {/* inner orbit — counter-clockwise */}
            <motion.g
              animate={{ rotate: -360 }}
              transition={{
                duration: 4.2 * mult,
                ease: "linear",
                repeat: Infinity,
              }}
            >
              <circle cx="24" cy="24" r="14.5" fill="none" stroke="none" />
              <circle
                cx="24"
                cy="24"
                r={INNER_R}
                fill="none"
                stroke="currentColor"
                strokeWidth="1"
                opacity="0.14"
              />
              <path
                d="M 14.04 15.64 A 13 13 0 0 1 24 11"
                fill="none"
                stroke={`url(#trail-i-${uid})`}
                strokeWidth="2"
                strokeLinecap="round"
              />
              <circle cx="24" cy="11" r="1.5" fill="currentColor" />
            </motion.g>
          </>
        )}
      </svg>
    </LoaderStage>
  );
}
