"use client";


import { cn } from "@/lib/utils";
import { LoaderStage, SPEED, TONE_CLASSES, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const EXCHANGE = 2.4;

/**
 * QuantumDotsLoader — four dots on one ring, two circling clockwise and two
 * against them, phased so partners perpetually exchange places — a
 * near-miss on every pass. The loader for entangled work.
 */
export function QuantumDotsLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const orbitR = `${Math.round(size * 0.32)}px`;
  const dotR = Math.max(2.5, size * 0.1);
  const dotStyle = { width: dotR, height: dotR } as const;
  const dotClass = cn("block rounded-full", TONE_CLASSES[tone].bg);

  /* the four riders: clockwise pair + counterclockwise pair, each phased
     opposite its partner — exchanges on every half turn */
  const riders = [
    { reverse: false, delay: 0, opacity: 1 },
    { reverse: false, delay: (-EXCHANGE * mult) / 2, opacity: 0.75 },
    { reverse: true, delay: 0, opacity: 0.6 },
    { reverse: true, delay: (-EXCHANGE * mult) / 2, opacity: 0.45 },
  ] as const;

  return (
    <LoaderStage name="quantum dots" size={size} speed={speed} tone={tone} {...rest}>
      <div className="relative h-full w-full">
        {/* the exchange ring — faint */}
        <span
          className="absolute inset-[12%] rounded-full border border-current"
          style={{ opacity: 0.14 }}
        />

        {reduce ? (
          /* static: the four dots resting at the compass points */
          <>
            <span
              className={dotClass}
              style={{ ...dotStyle, position: "absolute", left: "50%", top: "12%", marginLeft: -dotR / 2 }}
            />
            <span
              className={dotClass}
              style={{ ...dotStyle, position: "absolute", left: "50%", bottom: "12%", marginLeft: -dotR / 2, opacity: 0.75 }}
            />
            <span
              className={dotClass}
              style={{ ...dotStyle, position: "absolute", left: "12%", top: "50%", marginTop: -dotR / 2, opacity: 0.6 }}
            />
            <span
              className={dotClass}
              style={{ ...dotStyle, position: "absolute", right: "12%", top: "50%", marginTop: -dotR / 2, opacity: 0.45 }}
            />
          </>
        ) : (
          riders.map((rider, i) => (
            <div key={i} className="pointer-events-none absolute inset-0 grid place-items-center">
              <div
                className="flex items-center justify-center"
                style={
                  {
                    "--orbit-r": orbitR,
                    animation: `orbit ${EXCHANGE * mult}s linear infinite`,
                    animationDelay: `${rider.delay}s`,
                    animationDirection: rider.reverse ? "reverse" : "normal",
                  } as React.CSSProperties
                }
              >
                <span className={dotClass} style={{ ...dotStyle, opacity: rider.opacity }} />
              </div>
            </div>
          ))
        )}
      </div>
    </LoaderStage>
  );
}
