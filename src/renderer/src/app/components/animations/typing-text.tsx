"use client";

import { useEffect, useState } from "react";


import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface TypingTextProps {
  /** Phrases cycled in order (typed, held, deleted). */
  phrases: string[];
  /** Ms per typed character (default 30). */
  typeSpeedMs?: number;
  /** Render in the mono face (default true). */
  mono?: boolean;
  className?: string;
}

const HOLD_MS = 1400;
const DELETE_MS = 16;

/**
 * Typewriter — types each phrase, holds, deletes, then advances; a block
 * caret blinks on the global `caret-blink` keyframes.
 */
export function TypingText({ phrases, typeSpeedMs = 30, mono = true, className }: TypingTextProps) {
  const reduced = useAppReducedMotion();
  const [index, setIndex] = useState(0);
  const [text, setText] = useState("");
  const [deleting, setDeleting] = useState(false);

  const phrase = phrases.length > 0 ? phrases[index % phrases.length] : "";

  useEffect(() => {
    if (reduced || phrase === "") return;
    let timer: ReturnType<typeof setTimeout>;
    if (!deleting) {
      timer =
        text.length < phrase.length
          ? setTimeout(() => setText(phrase.slice(0, text.length + 1)), typeSpeedMs)
          : setTimeout(() => setDeleting(true), HOLD_MS);
    } else if (text.length > 0) {
      timer = setTimeout(() => setText(phrase.slice(0, -1)), DELETE_MS);
    } else {
      // Deletion finished — advance to the next phrase on the next tick.
      timer = setTimeout(() => {
        setDeleting(false);
        setIndex((i) => (i + 1) % phrases.length);
      }, DELETE_MS);
    }
    return () => clearTimeout(timer);
  }, [text, deleting, phrase, phrases.length, typeSpeedMs, reduced]);

  const caret = (
    <span
      aria-hidden
      className="animate-caret-blink ml-0.5 inline-block h-[1em] w-[0.55em] translate-y-[0.15em] bg-[var(--caret)]"
    />
  );

  if (reduced) {
    return (
      <span className={cn(mono && "font-mono", className)}>
        {phrase}
        {caret}
      </span>
    );
  }

  return (
    <span className={cn(mono && "font-mono", className)}>
      {text}
      {caret}
    </span>
  );
}
