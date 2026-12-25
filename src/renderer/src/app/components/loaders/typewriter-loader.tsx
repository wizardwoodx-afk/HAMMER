"use client";

import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";
import {
  LoaderStage,
  SPEED,
  TONE_CLASSES,
  type LoaderProps,
} from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface TypewriterLoaderProps extends LoaderProps {
  /** Phrases typed in sequence. */
  phrases?: string[];
}

const DEFAULT_PHRASES: string[] = [
  "forging plan…",
  "routing to forge…",
  "executing step 1/4…",
  "verifying…",
];

type Phase = "typing" | "holding" | "deleting" | "paused";

/**
 * TypewriterLoader — status phrases typed in, held, deleted, cycled;
 * a block caret blinks at the writing head. Mono, terminal-flavored.
 */
export function TypewriterLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  phrases = DEFAULT_PHRASES,
  ...rest
}: TypewriterLoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const [view, setView] = useState({ phrase: 0, chars: 0 });

  useEffect(() => {
    if (reduce) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let phrase = 0;
    let chars = 0;
    let phase: Phase = "typing";
    const type = 70 * mult;
    const hold = 1150 * mult;
    const del = 38 * mult;
    const pause = 420 * mult;

    const step = () => {
      if (cancelled) return;
      const full = phrases[phrase];
      if (phase === "typing") {
        chars = Math.min(chars + 1, full.length);
        if (chars === full.length) {
          phase = "holding";
          timer = setTimeout(step, hold);
        } else {
          timer = setTimeout(step, type);
        }
      } else if (phase === "holding") {
        phase = "deleting";
        timer = setTimeout(step, del);
      } else if (phase === "deleting") {
        chars = Math.max(chars - 1, 0);
        if (chars === 0) {
          phrase = (phrase + 1) % phrases.length;
          phase = "paused";
          timer = setTimeout(step, pause);
        } else {
          timer = setTimeout(step, del);
        }
      } else {
        phase = "typing";
        timer = setTimeout(step, type);
      }
      setView({ phrase, chars });
    };

    timer = setTimeout(step, type);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [reduce, mult, phrases]);

  const text = reduce
    ? phrases[0]
    : phrases[view.phrase].slice(0, view.chars);
  const fontSize = Math.max(5, size * 0.175);

  return (
    <LoaderStage
      name="typewriter"
      aspect={2.8}
      size={size}
      speed={speed}
      tone={tone}
      {...rest}
    >
      <div className="flex h-full w-full items-center overflow-hidden">
        <p
          className="whitespace-nowrap font-mono leading-none"
          style={{ fontSize: `${fontSize}px`, letterSpacing: "0.02em" }}
        >
          {text}
          <span
            className={cn(
              "animate-caret-blink ml-[0.18em] inline-block rounded-[1px] align-[-0.08em]",
              TONE_CLASSES[tone].bg,
            )}
            style={{ width: "0.5em", height: "0.95em" }}
          />
        </p>
      </div>
    </LoaderStage>
  );
}
