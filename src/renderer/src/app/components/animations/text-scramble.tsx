"use client";

import { useEffect, useState } from "react";


import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface TextScrambleProps {
  text: string;
  /** Change this value to replay the scramble. */
  trigger?: string | number;
  /** Resolve time in seconds (default 0.8). */
  durationSec?: number;
  mono?: boolean;
  className?: string;
}

const GLYPHS = "!<>-_\\/[]{}—=+*^?#";

/**
 * Headline decoder — the text resolves left-to-right out of a random glyph
 * fog via a rAF loop. Replays whenever `trigger` changes.
 */
export function TextScramble({ text, trigger, durationSec = 0.8, mono = true, className }: TextScrambleProps) {
  const reduced = useAppReducedMotion();
  const [display, setDisplay] = useState(text);

  useEffect(() => {
    if (reduced) return;
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / (durationSec * 1000));
      const resolved = Math.floor(progress * text.length);
      let out = text.slice(0, resolved);
      for (let i = resolved; i < text.length; i += 1) {
        const ch = text[i];
        out += ch === " " ? " " : GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
      }
      setDisplay(out);
      if (progress < 1) raf = requestAnimationFrame(tick);
      else setDisplay(text);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [text, trigger, durationSec, reduced]);

  return <span className={cn(mono && "font-mono", className)}>{reduced ? text : display}</span>;
}
