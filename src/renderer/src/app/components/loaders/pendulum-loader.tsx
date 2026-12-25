"use client";


import { cn } from "@/lib/utils";
import { LoaderStage, SPEED, TONE_CLASSES, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const SWING = 1.6;

/**
 * PendulumLoader — a bob swinging between two anchors on a physical ease
 * (slow at the extremes, quick through the low point), its string drawn
 * hairline-thin from the pivot. Newton's cradle, mid-thought.
 */
export function PendulumLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const stringW = Math.max(1, size * 0.03);
  const bobR = Math.max(2.5, size * 0.11);

  return (
    <LoaderStage name="pendulum" size={size} speed={speed} tone={tone} {...rest}>
      <div className="relative h-full w-full">
        {/* the pivot */}
        <span
          className="absolute left-1/2 top-[4%] block -translate-x-1/2 rounded-full"
          style={{
            width: bobR * 0.5,
            height: bobR * 0.5,
            background: "currentColor",
            opacity: 0.85,
          }}
        />

        {/* the pendulum — a zero-width anchor at top-center; the arm swings from it */}
        <div className="absolute left-1/2 top-[6%] h-[74%] w-0">
          <div
            className="absolute top-0 block"
            style={{
              width: stringW,
              height: "100%",
              marginLeft: -stringW / 2,
              transformOrigin: "top center",
              ...(reduce
                ? { transform: "rotate(16deg)" }
                : {
                    animation: `pendulum-swing ${SWING * mult}s cubic-bezier(0.45, 0, 0.55, 1) infinite alternate`,
                  }),
            }}
          >
            {/* the string */}
            <span
              className="absolute inset-0 block"
              style={{
                background:
                  "linear-gradient(to bottom, currentColor, color-mix(in oklch, currentColor 35%, transparent))",
                opacity: 0.6,
              }}
            />
            {/* the bob */}
            <span
              className={cn(
                TONE_CLASSES[tone].bg,
                "absolute left-1/2 block -translate-x-1/2 rounded-full",
              )}
              style={{
                top: "100%",
                width: bobR,
                height: bobR,
                marginTop: -bobR / 2,
                boxShadow: `0 0 ${bobR * 0.9}px -1px color-mix(in oklch, currentColor 40%, transparent)`,
              }}
            />
          </div>
        </div>

        {/* the two anchors the bob swings between */}
        <span
          className="absolute bottom-[4%] left-[7%] block rounded-full"
          style={{ width: bobR * 0.34, height: bobR * 0.34, background: "currentColor", opacity: 0.4 }}
        />
        <span
          className="absolute bottom-[4%] right-[7%] block rounded-full"
          style={{ width: bobR * 0.34, height: bobR * 0.34, background: "currentColor", opacity: 0.4 }}
        />
      </div>
    </LoaderStage>
  );
}
