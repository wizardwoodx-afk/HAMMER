"use client";

import { motion } from "framer-motion";
import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/** The conveyor belt of agent log lines. */
const LINES = [
  "spawn agent",
  "plan: 4 steps",
  "exec step 2/4",
  "stream 42 tok/s",
] as const;

const CYCLE = 3.2;

/**
 * LogStreamLoader — mono log lines riding an infinite conveyor: rows rise
 * toward a masked, fading top while fresh `▸` lines keep arriving below.
 */
export function LogStreamLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const rowHeight = size / 4;
  const fontSize = Math.max(6.5, size * 0.165);
  const mask = {
    maskImage: "linear-gradient(to top, black 58%, transparent 96%)",
    WebkitMaskImage: "linear-gradient(to top, black 58%, transparent 96%)",
  };

  return (
    <LoaderStage
      name="log stream"
      aspect={2.2}
      size={size}
      speed={speed}
      {...rest}
    >
      <div className="relative h-full w-full overflow-hidden" style={mask}>
        {(reduce ? LINES : [...LINES, ...LINES]).map((line, e) => {
          const content = (
            <>
              <span className="text-primary">▸</span>
              <span className="truncate text-foreground/85">{line}</span>
            </>
          );
          if (reduce) {
            return (
              <div
                key={line}
                className="absolute inset-x-0 flex items-center gap-[0.45em] font-mono"
                style={{
                  top: e * rowHeight,
                  height: rowHeight,
                  fontSize: `${fontSize}px`,
                  letterSpacing: "0.02em",
                  opacity: [1, 0.62, 0.42, 0.28][e],
                }}
              >
                {content}
              </div>
            );
          }
          return (
            <motion.div
              key={`${line}-${e}`}
              className="absolute inset-x-0 flex items-center gap-[0.45em] font-mono"
              style={{
                top: e * rowHeight,
                height: rowHeight,
                fontSize: `${fontSize}px`,
                letterSpacing: "0.02em",
              }}
              animate={{ y: [0, -4 * rowHeight] }}
              transition={{
                duration: CYCLE * mult,
                ease: "linear",
                repeat: Infinity,
              }}
            >
              {content}
            </motion.div>
          );
        })}
      </div>
    </LoaderStage>
  );
}
