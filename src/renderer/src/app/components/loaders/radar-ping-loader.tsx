"use client";


import { cn } from "@/lib/utils";
import { LoaderStage, SPEED, TONE_CLASSES, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const PING = 2.1;

/**
 * RadarPingLoader — sonar: a steady core dot with soft halo rings pinging
 * outward, staggered so one is always mid-flight, each fading as it
 * expands — the loader for "listening for something out there".
 */
export function RadarPingLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const coreR = Math.max(3, size * 0.13);

  return (
    <LoaderStage name="radar ping" size={size} speed={speed} tone={tone} {...rest}>
      <div className="relative h-full w-full">
        {/* the pinging rings — soft halos, not borders */}
        {[0, 1, 2].map((i) =>
          reduce ? (
            <span
              key={i}
              className="absolute inset-[6%] rounded-full"
              style={{
                background:
                  "radial-gradient(circle, transparent 58%, color-mix(in oklch, currentColor 30%, transparent) 72%, transparent 86%)",
                opacity: 0.28 - i * 0.07,
              }}
            />
          ) : (
            <span
              key={i}
              className="absolute inset-[6%] rounded-full"
              style={{
                background:
                  "radial-gradient(circle, transparent 58%, color-mix(in oklch, currentColor 42%, transparent) 74%, transparent 88%)",
                animation: `ping-ring ${PING * mult}s var(--ease-glide) ${(i * PING * mult) / 3}s infinite`,
              }}
            />
          ),
        )}

        {/* the steady core — the listening dot */}
        <span
          className={cn(
            "absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full",
            TONE_CLASSES[tone].bg,
          )}
          style={{
            width: coreR,
            height: coreR,
            boxShadow: `0 0 ${coreR}px -1px color-mix(in oklch, currentColor 45%, transparent)`,
            ...(reduce ? null : { animation: "pulse-dot 2s ease-in-out infinite" }),
          }}
        />
      </div>
    </LoaderStage>
  );
}
