"use client";

/* ============================================================================
   THE WORKING WORD
   ----------------------------------------------------------------------------
   The word for the work in hand ("Thinking", "Searching", a tool's verb). It
   is set letter by letter; while the work runs, a soft swell passes through
   the letters the way breath passes through a spoken word: each one brightens
   and lifts by a hair, then settles, and there is a rest before the next pass.
   When the step changes the old word leaves first. Under Reduced motion the
   letters hold still and the whole word breathes.
   ========================================================================= */

import { useEffect, useState, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { splitChars } from "./text-shimmer";
import "./fade-glow-text.css";

const LEAVE_MS = 140;

/** One working word, drawn in letters. Silent: the caller owns announcing it.
 *  The letters are painted from CSS, so the page holds the word once. */
export function LiveWord({ text, className }: { text: string; className?: string }) {
  return (
    <span className={cn("si-word", className)}>
      <span className="sr-only">{text}</span>
      <span key={text} aria-hidden="true">
        {splitChars(text).map((char, index) => (
          <span
            key={index}
            className="si-word-letter"
            data-letter={char}
            style={{ "--i": index } as CSSProperties}
          />
        ))}
      </span>
    </span>
  );
}

export function FadeGlowText({
  text,
  className,
}: {
  /** The current step's word; a change lets the old word leave, then sets the new. */
  text: string;
  className?: string;
}) {
  const [shown, setShown] = useState(text);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (text === shown) {
      setLeaving(false);
      return;
    }
    setLeaving(true);
    const timer = window.setTimeout(() => {
      setShown(text);
      setLeaving(false);
    }, LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [text, shown]);

  return (
    <span role="status" className={cn("inline-flex min-w-0", className)}>
      <LiveWord text={shown} className={cn(leaving && "si-word-leaving")} />
    </span>
  );
}
