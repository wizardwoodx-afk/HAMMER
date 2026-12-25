"use client";

/* SelfImpulse motion system. All rights reserved. */

/* ============================================================================
   TEXT SHIMMER — a light window crossing a word while it works
   ----------------------------------------------------------------------------
   Each grapheme becomes one grid cell holding two copies of itself: the base
   word and a clipped shimmer layer. The shimmer layer carries a masked sweep
   window whose text counter-translates by the same amount, so the light
   travels while the letters stay exactly where they are (transforms only -
   see text-shimmer.css for the clocks).

   The lifecycle is an explicit machine (text-shimmer-machine.ts), ported with
   the loader system: active shows and sweeps, fading crossfades back to plain
   text while the sweep finishes, inactive runs nothing. Reduced motion
   short-circuits the fade. The stylesheet slows the sweep under the app's
   Reduced motion mode instead of freezing it (a frozen working word reads as
   hung).

   Accessibility: the full string sits in a visually hidden span and every
   visual cell is aria-hidden, so assistive tech reads the word once, whole -
   never one letter at a time.
   ========================================================================= */

import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { useReducedMotionMode } from "@/motion/reduced-motion";
import {
  createTextShimmerState,
  DISPOSED_TEXT_SHIMMER_EVENT,
  selectTextShimmerActive,
  selectTextShimmerRunning,
  syncTextShimmerEvent,
  TEXT_SHIMMER_SWAP_MS,
  transitionTextShimmer,
  type TextShimmerEvent,
  type TextShimmerState,
} from "./text-shimmer-machine";
import "./text-shimmer.css";

/**
 * Split text into the cells the shimmer draws: graphemes when the runtime can
 * segment them (so a joined emoji stays one cell), code points otherwise.
 */
export function splitChars(text: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    try {
      const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
      return [...segmenter.segment(text)].map((part) => part.segment);
    } catch {
      /* fall through to code points */
    }
  }
  return Array.from(text);
}

export interface TextShimmerProps {
  /** The word(s) to draw. Rendered whole for assistive tech. */
  text: string;
  /** Run the sweep. false parks the plain base word. Default true. */
  active?: boolean;
  className?: string;
}

function useShimmerState(active: boolean): TextShimmerState {
  const reducedMotion = useReducedMotionMode();
  const [state, setState] = useState(() => createTextShimmerState(active));
  const current = useRef(state);
  current.current = state;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const dispatch = useCallback((event: TextShimmerEvent) => {
    const previous = current.current;
    const next = transitionTextShimmer(previous, event);

    if (next === previous) return;
    clearTimeout(timer.current);
    timer.current = undefined;

    if (next.status === "disposed") {
      current.current = next;
      return;
    }
    current.current = next;
    setState(next);

    if (next.status !== "fading") return;
    const attempt = next.attempt;
    timer.current = setTimeout(() => dispatch({ type: "settled", attempt }), TEXT_SHIMMER_SWAP_MS);
  }, []);

  useEffect(() => {
    dispatch(syncTextShimmerEvent(active, reducedMotion));
  }, [active, reducedMotion, dispatch]);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      dispatch(DISPOSED_TEXT_SHIMMER_EVENT);
    },
    [dispatch],
  );

  return state;
}

export function TextShimmer({ text, active = true, className }: TextShimmerProps) {
  const state = useShimmerState(active);
  const shown = selectTextShimmerActive(state);
  const running = selectTextShimmerRunning(state);

  return (
    <span className={cn("text-shimmer", className)} data-active={shown ? "true" : undefined}>
      <span className="sr-only">{text}</span>
      {splitChars(text).map((char, index) => (
        <span
          key={`${index}-${char}`}
          aria-hidden="true"
          className="ts-char"
          style={{ "--ts-index": index } as CSSProperties}
        >
          <span className="ts-base">{char}</span>
          <span className="ts-shimmer" data-run={running ? "true" : undefined}>
            {char}
            <span className="ts-sweep">
              <span className="ts-sweep-text">{char}</span>
            </span>
          </span>
        </span>
      ))}
    </span>
  );
}
