"use client";

import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";
import { LoaderStage, SPEED, TONE_CLASSES, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/**
 * AgentPulseLoader — the agent-avatar heartbeat: a slowly spinning dashed
 * ring, a breathing inner disc, and a single spark orbiting on `--orbit-r`.
 * Built from the app's CSS motion vocabulary (`animate-spin-slow`,
 * `animate-breathe`, `animate-orbit`), durations tuned by `speed`.
 */
export function AgentPulseLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const orbitR = size * 0.36;
  const spark = size * 0.13;
  const sparkStyle = {
    "--orbit-r": `${orbitR}px`,
    width: spark,
    height: spark,
    marginLeft: -spark / 2,
    marginTop: -spark / 2,
  } as CSSProperties;

  return (
    <LoaderStage name="agent pulse" size={size} speed={speed} tone={tone} {...rest}>
      <div className="relative h-full w-full">
        {/* dashed outer ring */}
        <div
          className={cn(
            "absolute inset-0 rounded-full border border-dashed border-current/40",
            !reduce && "animate-spin-slow",
          )}
          style={reduce ? undefined : { animationDuration: `${9 * mult}s` }}
        />

        {/* breathing disc */}
        <div
          className={cn(
            "absolute inset-[26%] rounded-full border border-current/30 bg-current/15",
            !reduce && "animate-breathe",
          )}
          style={
            reduce
              ? { opacity: 0.85 }
              : { animationDuration: `${4.5 * mult}s` }
          }
        />

        {/* core anchor */}
        <span className="absolute left-1/2 top-1/2 w-[9%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-current/70" style={{ aspectRatio: "1 / 1" }} />

        {/* orbiting spark */}
        {reduce ? (
          <span
            className={cn(
              "absolute top-1/2 rounded-full",
              TONE_CLASSES[tone].bg,
            )}
            style={{ ...sparkStyle, left: "86%" }}
          />
        ) : (
          <span
            className={cn(
              "absolute left-1/2 top-1/2 animate-orbit rounded-full",
              "shadow-[0_0_10px_var(--glow)]",
              TONE_CLASSES[tone].bg,
            )}
            style={{ ...sparkStyle, animationDuration: `${8 * mult}s` }}
          />
        )}
      </div>
    </LoaderStage>
  );
}
