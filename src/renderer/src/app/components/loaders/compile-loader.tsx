"use client";

import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/** Build steps: ✓ marks land in success green; the last step stays molten. */
const STEPS = [
  { text: "resolving deps", ok: true },
  { text: "typechecking", ok: true },
  { text: "lint", ok: true },
  { text: "binding tools", ok: true },
  { text: "igniting forge…", ok: false },
] as const;

const CYCLE = 3.4;

/** Step k appears at this cycle fraction. */
const appearsAt = (k: number) => 0.06 + k * 0.13;

/**
 * CompileLoader — a mono mini-terminal building itself line by line,
 * checkmarks landing in success green, until the forge ignites and the
 * whole buffer fades to start over.
 */
export function CompileLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const fontSize = Math.max(4.5, size * 0.115);

  return (
    <LoaderStage
      name="compile"
      aspect={2.2}
      size={size}
      speed={speed}
      {...rest}
    >
      <div className="flex h-full w-full flex-col overflow-hidden rounded-[9%] border border-border bg-background/70">
        {/* terminal chrome */}
        <div className="flex items-center gap-[5%] border-b border-border px-[8%] py-[6%]">
          <span className="h-[4.5%] w-[4.5%] min-h-px min-w-px rounded-full bg-border" />
          <span className="h-[4.5%] w-[4.5%] min-h-px min-w-px rounded-full bg-border" />
          <span className="h-[4.5%] w-[4.5%] min-h-px min-w-px rounded-full bg-border" />
        </div>

        {/* build log */}
        <div className="flex flex-1 flex-col justify-evenly px-[9%] py-[5%]">
          {STEPS.map((step, k) => {
            const at = appearsAt(k);
            const line = (
              <p
                className={cn(
                  "flex items-center justify-between font-mono leading-none",
                  step.ok ? "text-foreground/80" : "text-primary",
                )}
                style={{ fontSize: `${fontSize}px` }}
              >
                <span className={cn(!step.ok && "animate-flicker")}>
                  {step.text}
                </span>
                {step.ok ? (
                  <span className="text-success" aria-hidden="true">
                    ✓
                  </span>
                ) : null}
              </p>
            );
            if (reduce) return <div key={step.text}>{line}</div>;
            return (
              <motion.div
                key={step.text}
                animate={{
                  opacity: [0, 0, 1, 1, 0],
                  y: [2, 2, 0, 0, 0],
                }}
                transition={{
                  duration: CYCLE * mult,
                  opacity: { times: [0, at, at + 0.05, 0.86, 0.96] },
                  y: { times: [0, at, at + 0.05, 0.86, 0.96] },
                  ease: "linear",
                  repeat: Infinity,
                }}
              >
                {line}
              </motion.div>
            );
          })}
        </div>
      </div>
    </LoaderStage>
  );
}
