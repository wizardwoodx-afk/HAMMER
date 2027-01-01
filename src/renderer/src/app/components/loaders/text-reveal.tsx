"use client";

/* SelfImpulse motion system. All rights reserved. */

/* ============================================================================
   TEXT REVEAL — a width-morphing text swap with a gradient-edge wipe
   ----------------------------------------------------------------------------
   The machine (text-reveal-machine.ts) owns the phases: measure the first text
   for one painted frame, then wipe the old text out while the new one wipes in,
   growing the track to the wider of the two. This component only runs the
   machine's effects (refs, frames, the fonts timeout) and paints its state.
   The wipe itself is CSS; reduced motion turns it off in the stylesheet.
   ========================================================================= */

import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  createTextRevealState,
  selectTextRevealEntering,
  selectTextRevealLeaving,
  selectTextRevealReady,
  selectTextRevealSwapping,
  selectTextRevealTrackWidth,
  TEXT_REVEAL_READY_TIMEOUT_MS,
  transitionTextReveal,
  type TextRevealEvent,
  type TextRevealState,
} from "./text-reveal-machine";
import "./text-reveal.css";

// A number gets the unit; a string is already a CSS value.
const css = (value: number | string | undefined, fallback: number, unit: "px" | "ms"): string => {
  if (value === undefined) return `${fallback}${unit}`;

  return typeof value === "number" ? `${value}${unit}` : value;
};

const pct = (value: number | undefined, fallback: number): string => `${value ?? fallback}%`;

export interface TextRevealProps {
  text?: string;
  className?: string;
  /** Classes for the word itself, such as the text light. */
  textClassName?: string;
  duration?: number | string;
  /** Gradient edge softness as a percentage of the mask (0 = hard wipe, 17 = soft). */
  edge?: number;
  /** Optional small vertical travel for entering text (px). Default 0. */
  travel?: number | string;
  spring?: string;
  springSoft?: string;
  growOnly?: boolean;
  truncate?: boolean;
}

export function TextReveal({
  text,
  className,
  textClassName,
  duration,
  edge,
  travel,
  spring,
  springSoft,
  growOnly = true,
  truncate,
}: TextRevealProps) {
  const [machine, setMachine] = useState<TextRevealState>(() => createTextRevealState(text));
  const machineRef = useRef(machine);
  const inRef = useRef<HTMLSpanElement | null>(null);
  const outRef = useRef<HTMLSpanElement | null>(null);
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const frame = useRef<number | undefined>(undefined);
  const readyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dispatchRef = useRef<(event: TextRevealEvent) => void>(() => {});

  const win = () => inRef.current?.scrollWidth ?? 0;
  const wout = () => outRef.current?.scrollWidth ?? 0;

  const cancelFrame = useCallback(() => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
  }, []);

  const onFrame = useCallback(
    (finish: () => void) => {
      cancelFrame();

      if (typeof requestAnimationFrame !== "function") return finish();
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined;
        finish();
      });
    },
    [cancelFrame],
  );

  const dispatch = useCallback(
    (event: TextRevealEvent) => {
      const next = transitionTextReveal(machineRef.current, event);

      // Commit first: the effects measure the text nodes this state renders.
      if (next.state !== machineRef.current) {
        machineRef.current = next.state;
        if (next.state.status !== "disposed") setMachine(next.state);
      }

      for (const effect of next.effects) {
        if (effect.type === "measure.entering") {
          dispatchRef.current({ type: "width.measured", widthPx: win(), growOnly });
        } else if (effect.type === "ready.frame") {
          onFrame(() => dispatchRef.current({ type: "ready.settled", widthPx: win(), growOnly }));
        } else if (effect.type === "swap.frame") {
          onFrame(() => {
            const widthPx = Math.max(win(), wout());
            void rootRef.current?.offsetHeight;
            dispatchRef.current({ type: "swap.settled", attempt: effect.attempt, widthPx, growOnly });
          });
        } else if (effect.type === "cancel.frame") {
          cancelFrame();
        } else {
          clearTimeout(readyTimer.current);
          readyTimer.current = undefined;
        }
      }
    },
    [cancelFrame, growOnly, onFrame],
  );

  dispatchRef.current = dispatch;

  useEffect(() => {
    dispatch({ type: "text.changed", text });
  }, [dispatch, text]);

  useEffect(() => {
    dispatch({ type: "width.measured", widthPx: win(), growOnly });

    if (typeof requestAnimationFrame !== "function") {
      dispatch({ type: "ready.settled", widthPx: win(), growOnly });

      return;
    }

    readyTimer.current = setTimeout(
      () => dispatch({ type: "ready.timed-out", widthPx: win(), growOnly }),
      TEXT_REVEAL_READY_TIMEOUT_MS,
    );
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    const settle = () => dispatch({ type: "fonts.settled", widthPx: win(), growOnly });

    if (!fonts) settle();
    else void fonts.ready.finally(settle);

    // React can remount an effect (StrictMode), so cleanup only cancels the
    // pending work instead of poisoning the machine for the next mount.
    return () => {
      cancelFrame();
      clearTimeout(readyTimer.current);
      readyTimer.current = undefined;
    };
  }, [cancelFrame, dispatch, growOnly]);

  return (
    <span
      ref={rootRef}
      data-component="text-reveal"
      data-ready={selectTextRevealReady(machine) ? "true" : "false"}
      data-swapping={selectTextRevealSwapping(machine) ? "true" : "false"}
      data-truncate={truncate ? "true" : "false"}
      className={className}
      aria-label={text ?? ""}
      style={
        {
          "--text-reveal-duration": css(duration, 450, "ms"),
          "--text-reveal-edge": pct(edge, 17),
          "--text-reveal-travel": css(travel, 0, "px"),
          "--text-reveal-spring": spring ?? "cubic-bezier(0.34, 1.08, 0.64, 1)",
          "--text-reveal-spring-soft": springSoft ?? "cubic-bezier(0.34, 1, 0.64, 1)",
        } as CSSProperties
      }
    >
      <span data-slot="text-reveal-track" style={{ width: selectTextRevealTrackWidth(machine, truncate) }}>
        <span data-slot="text-reveal-entering" className={textClassName} ref={inRef}>
          {selectTextRevealEntering(machine)}
        </span>
        <span data-slot="text-reveal-leaving" aria-hidden ref={outRef}>
          {selectTextRevealLeaving(machine).trim()}
        </span>
      </span>
    </span>
  );
}
