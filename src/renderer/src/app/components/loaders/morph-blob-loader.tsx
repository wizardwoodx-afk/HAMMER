"use client";


import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const MORPH = 6.5;
const PUMP = 2.6;

/**
 * MorphBlobLoader — a blob whose radius and volume both wander (blob-morph
 * + blob-pump on one element), with an inner light swelling in
 * counterphase (glow-pump) and a bloom breathing behind it.
 */
export function MorphBlobLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];

  return (
    <LoaderStage name="morph blob" size={size} speed={speed} {...rest}>
      <div className="relative h-full w-full">
        {/* the breathing bloom */}
        <div
          className="absolute inset-[-10%] rounded-full bg-current opacity-15"
          style={{
            filter: `blur(${Math.max(3, size * 0.18)}px)`,
            ...(reduce
              ? null
              : { animation: `bloom-breathe ${PUMP * 1.4 * mult}s ease-in-out infinite` }),
          }}
        />

        {/* the blob — radius morphs while volume pumps */}
        <div
          className="absolute inset-[16%]"
          style={{
            borderRadius: "42% 58% 55% 45% / 48% 44% 56% 52%",
            background:
              "radial-gradient(circle at 34% 28%, color-mix(in oklch, currentColor 80%, transparent), color-mix(in oklch, currentColor 38%, transparent) 72%)",
            boxShadow:
              "inset 0 1.5px 2px oklch(1 0 0 / 0.3), inset 0 -2px 4px oklch(0 0 0 / 0.28)",
            ...(reduce
              ? null
              : {
                  animation: `blob-morph ${MORPH * mult}s ease-in-out infinite, blob-pump ${PUMP * mult}s ease-in-out infinite`,
                }),
          }}
        >
          {/* the inner light */}
          <span
            className="absolute left-[24%] top-[18%] block h-[46%] w-[46%] rounded-full"
            style={{
              background:
                "radial-gradient(circle, oklch(1 0 0 / 0.5), transparent 68%)",
              filter: `blur(${Math.max(1, size * 0.04)}px)`,
              ...(reduce
                ? { opacity: 0.6 }
                : { animation: `glow-pump ${PUMP * mult}s ease-in-out infinite` }),
            }}
          />
        </div>
      </div>
    </LoaderStage>
  );
}
