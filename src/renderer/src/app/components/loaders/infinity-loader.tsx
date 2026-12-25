"use client";


import { LoaderStage, SPEED, TONE_CLASSES, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const TRACE = 2.6;

/**
 * The lemniscate in a 48×48 stage — scaled per size so the dot and the
 * faint SVG track ride the exact same curve.
 */
const lemniscate = (s: number) =>
  `M ${24 * s} ${24 * s} C ${24 * s} ${10 * s}, ${44 * s} ${10 * s}, ${44 * s} ${24 * s}` +
  ` C ${44 * s} ${38 * s}, ${24 * s} ${38 * s}, ${24 * s} ${24 * s}` +
  ` C ${24 * s} ${10 * s}, ${4 * s} ${10 * s}, ${4 * s} ${24 * s}` +
  ` C ${4 * s} ${38 * s}, ${24 * s} ${38 * s}, ${24 * s} ${24 * s} Z`;

/**
 * InfinityLoader — a dot tracing the infinity path: into the right loop,
 * around, through the crossing, around the left loop, home — forever. The
 * track is drawn faint; the dot does the talking. (offset-path, CSS-only.)
 */
export function InfinityLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const s = size / 48;
  const dotR = Math.max(2.5, size * 0.07);

  return (
    <LoaderStage name="infinity" size={size} speed={speed} tone={tone} {...rest}>
      <div className="relative h-full w-full">
        {/* the faint track */}
        <svg
          viewBox="0 0 48 48"
          className="block h-full w-full"
          aria-hidden="true"
        >
          <path
            d={lemniscate(1)}
            fill="none"
            stroke="currentColor"
            strokeWidth={1.4}
            opacity={0.22}
          />
        </svg>

        {/* the tracing dot */}
        {reduce ? (
          <span
            className={TONE_CLASSES[tone].bg}
            style={{
              position: "absolute",
              left: "50%",
              top: "50%",
              width: dotR,
              height: dotR,
              marginLeft: -dotR / 2,
              marginTop: -dotR / 2,
              borderRadius: 999,
            }}
          />
        ) : (
          <span
            className={TONE_CLASSES[tone].bg}
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: dotR,
              height: dotR,
              borderRadius: 999,
              offsetPath: `path("${lemniscate(s)}")`,
              offsetRotate: "0deg",
              boxShadow: `0 0 ${dotR * 1.4}px -1px color-mix(in oklch, currentColor 40%, transparent)`,
              animation: `lemnis-trace ${TRACE * mult}s cubic-bezier(0.45, 0, 0.55, 1) infinite`,
            }}
          />
        )}
      </div>
    </LoaderStage>
  );
}
