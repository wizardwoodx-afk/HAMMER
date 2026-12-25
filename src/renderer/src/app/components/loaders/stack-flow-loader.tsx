"use client";


import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const FLOW = 2.6;
const PLATES = 3;

/**
 * StackFlowLoader — the queue made visible: three plates flowing down a
 * slot, fading in at the top and dissolving at the base, staggered so the
 * stack never runs empty. The loader for "work is being consumed".
 */
export function StackFlowLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const flow = FLOW * mult;

  return (
    <LoaderStage name="stack flow" size={size} speed={speed} {...rest}>
      <div className="relative h-full w-full">
        {/* the slot the plates fall through */}
        <div
          className="absolute inset-y-[4%] left-1/2 w-[54%] -translate-x-1/2 overflow-hidden rounded-[18%] border border-current/20"
          style={{ background: "color-mix(in oklch, currentColor 4%, transparent)" }}
        >
          {reduce ? (
            /* static: three plates resting in the stack */
            [0, 1, 2].map((i) => (
              <span
                key={i}
                className="absolute inset-x-[14%] block rounded-[6px] bg-current"
                style={{ height: "20%", top: `${34 + i * 20}%`, opacity: 0.32 + i * 0.18 }}
              />
            ))
          ) : (
            Array.from({ length: PLATES }, (_, i) => (
              <span
                key={i}
                className="absolute inset-x-[14%] block rounded-[6px] bg-current"
                style={{
                  height: "20%",
                  top: "40%",
                  animation: `plate-fall ${flow}s var(--ease-heavy) ${-(i / PLATES) * flow}s infinite`,
                }}
              />
            ))
          )}
        </div>

        {/* the base — where the queue lands */}
        <span
          className="absolute inset-x-[20%] bottom-[2%] block h-[7%] rounded-[8px]"
          style={{
            background: "color-mix(in oklch, currentColor 55%, transparent)",
            boxShadow: "0 2px 5px -1px color-mix(in oklch, currentColor 30%, transparent)",
          }}
        />
      </div>
    </LoaderStage>
  );
}
