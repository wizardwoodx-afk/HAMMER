"use client";

import type { CSSProperties, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { boneHash, jitterStyle } from "./jitter";
import { useBoneMotion } from "./motion-context";

/* ============================================================================
   AsciiBone — a word that is still arriving, character by character.
   ----------------------------------------------------------------------------
   The Vapi-footer school of ambient loading: a wordmark rendered in
   monospace where each character cell carries two ghost glyphs stacked
   on top of the real one. The ghosts flicker in for a single frame at
   rare, detuned moments (each cell on its own clock), so the field
   reads as a live signal — characters arriving from nowhere, then
   remembering themselves. Deterministic ghost picks (boneHash) keep
   server and client identical; hydration holds.

   Where it shines: terminal panels, code viewers, wordmark wells,
   anywhere the real UI will carry monospace identity or machine text.
   ========================================================================= */

/** the ghost ramp — the glyphs a character flickers through on its way
    to itself. Dots lead (lightest), heavy marks close (densest) */
const GHOST_RAMP = ["·", ":", "+", "*", "%", "#", "@", "▒"] as const;

export interface AsciiBoneProps extends HTMLAttributes<HTMLSpanElement> {
  /** the word the field is still resolving into */
  text: string;
  /** stable identity for the detune engine */
  seed?: string;
  /** base flicker period, seconds (default 5.2) */
  duration?: number;
  /** organic desync on/off — default ON */
  living?: boolean;
}

export function AsciiBone({
  text,
  seed = "ascii-bone",
  duration = 5.2,
  living = true,
  className,
  style,
  ...props
}: AsciiBoneProps) {
  const motionOn = useBoneMotion();
  return (
    <span
      className={cn(
        "font-mono tabular-nums whitespace-pre select-none",
        "text-[color-mix(in_oklch,var(--foreground)_38%,transparent)]",
        className,
      )}
      style={style}
      role="presentation"
      {...props}
    >
      {text.split("").map((char, i) => {
        /* spaces stay spaces — the ghost field only breathes where
           there is a character to resolve */
        if (char === " ") return <span key={i}> </span>;

        const cellSeed = `${seed}:${i}:${char}`;
        /* two deterministic ghost glyphs from the ramp, both different
           from each other so a flicker never shows the same ghost twice */
        const ghostA = GHOST_RAMP[Math.floor(boneHash(`${cellSeed}:a`) * GHOST_RAMP.length)];
        const ghostB = GHOST_RAMP[Math.floor(boneHash(`${cellSeed}:b`) * GHOST_RAMP.length)];

        /* the two ghost clocks run at co-prime base periods (5.2s vs
           6.7s) so their flickers drift past each other, never aligning */
        const clockA: CSSProperties = living && motionOn
          ? jitterStyle(`${cellSeed}:a`, { duration, delay: 0, amount: 0.3, span: 0.5 })
          : { "--bone-d": `${duration}s`, animationDelay: "0s" };
        const clockB: CSSProperties = living && motionOn
          ? jitterStyle(`${cellSeed}:b`, { duration: duration * 1.29, delay: 0, amount: 0.3, span: 0.5 })
          : { "--bone-d": `${duration * 1.29}s`, animationDelay: "0s" };

        return (
          <span key={i} className="ascii-cell">
            {char}
            {motionOn && (
              <>
                <span aria-hidden className="ascii-ghost ascii-ghost-a" style={clockA}>
                  {ghostA}
                </span>
                <span aria-hidden className="ascii-ghost ascii-ghost-b" style={clockB}>
                  {ghostB}
                </span>
              </>
            )}
          </span>
        );
      })}
    </span>
  );
}

/* ——— AsciiNoise — a full field, not one word: rows of resolving characters.
    The terminal that has not decided what it is yet. Each cell's base
    glyph is itself deterministic noise, so the field looks hand-scattered
    while staying hydration-stable. ——— */

export interface AsciiNoiseProps extends HTMLAttributes<HTMLDivElement> {
  /** cells across (default 26 — a terminal's worth) */
  columns?: number;
  /** rows down (default 3) */
  rows?: number;
  seed?: string;
  duration?: number;
  living?: boolean;
}

const FIELD_RAMP = ["·", "·", ":", "+", "*"] as const;

export function AsciiNoise({
  columns = 26,
  rows = 3,
  seed = "ascii-noise",
  duration = 5.2,
  living = true,
  className,
  style,
  ...props
}: AsciiNoiseProps) {
  const motionOn = useBoneMotion();
  return (
    <div
      className={cn("flex flex-col gap-y-1 font-mono whitespace-pre", className)}
      style={style}
      role="presentation"
      {...props}
    >
      {Array.from({ length: rows }, (_, r) => (
        <span key={r} className="select-none text-[color-mix(in_oklch,var(--foreground)_30%,transparent)]">
          {Array.from({ length: columns }, (_, c) => {
            const cellSeed = `${seed}:${r}:${c}`;
            const base = FIELD_RAMP[Math.floor(boneHash(cellSeed) * FIELD_RAMP.length)];
            const ghost =
              GHOST_RAMP[Math.floor(boneHash(`${cellSeed}:g`) * GHOST_RAMP.length)];
            const clock: CSSProperties = living && motionOn
              ? jitterStyle(cellSeed, { duration, delay: 0, amount: 0.34, span: 0.6 })
              : { "--bone-d": `${duration}s`, animationDelay: "0s" };
            return (
              <span key={c} className="ascii-cell">
                {base}
                {motionOn && (
                  <span aria-hidden className="ascii-ghost ascii-ghost-a" style={clock}>
                    {ghost}
                  </span>
                )}
              </span>
            );
          })}
        </span>
      ))}
    </div>
  );
}
