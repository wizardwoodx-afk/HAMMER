"use client";

/* SelfImpulse motion system. All rights reserved. */

/* ============================================================================
   ROLLING NUMBER — a whole number whose changed digits roll
   ----------------------------------------------------------------------------
   Up when it grows, down when it shrinks. Each digit rolls inside its own box
   on a bounce-free spring, by transform and opacity only, and swaps at once
   under reduced motion. Digits are tabular, so the width holds while they
   roll. The frame work rides the shared frame loop, not a loop per digit.
   ========================================================================= */

import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { frameLoop } from "@/motion/frame-loop";
import { useReducedMotionMode } from "@/motion/reduced-motion";
import { Spring, type DurationOptions } from "@/motion/spring";
import "./rolling-number.css";

const SETTLE: DurationOptions = { duration: 0.375, bounce: 0 };

/** The number as shown: finite, non-negative, whole. */
export function rollingText(value: number): string {
  return String(Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0);
}

/** Which way the digits roll: 1 when the value grew or stayed, -1 when it shrank. */
export function rollDirection(previous: string, next: string): 1 | -1 {
  return Number(next) < Number(previous) ? -1 : 1;
}

export interface RollingNumberProps {
  value: number;
  spring?: DurationOptions;
  className?: string;
}

export function RollingNumber({ value, spring = SETTLE, className }: RollingNumberProps) {
  const text = rollingText(value);
  const [shown, setShown] = useState<{ text: string; dir: 1 | -1 }>({ text, dir: 1 });

  useEffect(() => {
    setShown((current) => (current.text === text ? current : { text, dir: rollDirection(current.text, text) }));
  }, [text]);

  // Place values, most significant first, so each place keeps its digit box as digits appear and leave.
  const places = Array.from({ length: shown.text.length }, (_, index) => shown.text.length - 1 - index);

  return (
    <span data-component="rolling-number" className={cn(className)}>
      {places.map((place) => (
        <Digit
          key={place}
          digit={shown.text[shown.text.length - 1 - place] ?? ""}
          dir={shown.dir}
          spring={spring}
        />
      ))}
    </span>
  );
}

function Digit({ digit, dir, spring: duration }: { digit: string; dir: 1 | -1; spring: DurationOptions }) {
  const incoming = useRef<HTMLSpanElement | null>(null);
  const outgoing = useRef<HTMLSpanElement | null>(null);
  const spring = useRef<Spring | null>(null);
  const stop = useRef<(() => void) | null>(null);
  // Offsets in digit heights, down positive: the new digit enters from `enter`, the old one leaves from `from` to `to`.
  const enter = useRef(0);
  const from = useRef(0);
  const to = useRef(0);
  const last = useRef(digit);
  const reduced = useReducedMotionMode();

  const paint = useCallback(() => {
    const p = spring.current ? Math.max(0, Math.min(1, spring.current.value)) : 1;
    roll(incoming.current, enter.current * (1 - p));
    roll(outgoing.current, from.current + (to.current - from.current) * p);

    if (!spring.current && outgoing.current) outgoing.current.dataset.leaving = "";
  }, []);

  const tick = useCallback(
    (dt: number) => {
      spring.current?.step(dt);

      if (spring.current?.resting) spring.current = null;
      paint();

      if (spring.current) return true;
      stop.current = null;

      return false;
    },
    [paint],
  );

  useEffect(() => {
    const previous = last.current;
    last.current = digit;
    const incomingEl = incoming.current;
    const outgoingEl = outgoing.current;

    if (!incomingEl || !outgoingEl || digit === previous) return;

    if (reduced || !incomingEl.isConnected) {
      incomingEl.textContent = digit;
      spring.current = null;
      paint();

      return;
    }

    // A change mid-roll carries on from where both digits are, so together they never show less than one digit.
    const p = spring.current ? Math.max(0, Math.min(1, spring.current.value)) : 1;
    const now = { in: enter.current * (1 - p), out: from.current + (to.current - from.current) * p };
    const back = spring.current !== null && digit === outgoingEl.dataset.leaving;
    const near = back || Math.abs(now.in) <= Math.abs(now.out);
    const far = spring.current === null ? 1 : Math.min(1, Math.abs(near ? now.out : now.in));

    if (near) outgoingEl.dataset.leaving = previous;
    from.current = near ? now.in : now.out;
    to.current = -dir;
    enter.current = back ? now.out : dir * far;
    incomingEl.textContent = digit;
    spring.current = Spring.fromDuration(0, duration).set(1);
    paint();
    stop.current ??= frameLoop.add(tick);
  }, [digit, dir, duration, paint, reduced, tick]);

  useEffect(() => () => stop.current?.(), []);

  return (
    <span data-slot="rolling-number-digit">
      <span
        data-slot="rolling-number-glyph"
        ref={(el) => {
          incoming.current = el;
          if (el) el.textContent = digit;
        }}
      />
      {/* The leaving digit is drawn from its attribute, so the number's text is only ever the value it shows. */}
      <span
        data-slot="rolling-number-glyph"
        data-leaving=""
        aria-hidden="true"
        ref={(el) => {
          outgoing.current = el;
        }}
      />
    </span>
  );
}

function roll(el: HTMLElement | null, offset: number): void {
  if (!el) return;
  const still = Math.abs(offset) < 0.001;
  el.style.transform = still ? "" : `translate3d(0,${(offset * 100).toFixed(2)}%,0)`;
  el.style.opacity = still ? "" : (1 - Math.min(1, Math.abs(offset))).toFixed(4);
}
