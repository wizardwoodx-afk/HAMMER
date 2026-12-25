"use client";

import type { CSSProperties, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/* ============================================================================
   IdlePresence — idle is not off.
   ----------------------------------------------------------------------------
   The keep-alive layer from the 2026-2027 research (Direction 6 — the living
   mark): a resting surface that still breathes. Two instruments on the
   ambient beat: the wrapped object swells a hair (idle-breathe ≈2%), and a
   halo ring expands out of it and fades (idle-halo) — the way a living
   thing moves even while it waits. Wrap an avatar, a status dot, an
   empty-state emblem; give each instance its own stable seed so idle
   surfaces across the shell never breathe in lockstep.
   ========================================================================= */

export interface IdlePresenceProps extends HTMLAttributes<HTMLDivElement> {
  /** stable identity for the detune engine — same seed, same clock,
      different seeds, different breaths */
  seed?: string;
  /** the base breathing period, seconds (default 5.4 — the ambient beat) */
  duration?: number;
  /** detune swing, fraction of the period (default 0.22) */
  amount?: number;
  /** show the expanding halo ring (default true) */
  halo?: boolean;
  /** turn the object's own breathing off — halo only (for objects that
      must not move, only emanate) */
  still?: boolean;
}

/** a tiny stable string hash (fnv-1a, same family as the bone engine) —
    deterministic across server and client so hydration holds */
function hashSeed(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ((h >>> 0) % 100000) / 100000;
}

export function IdlePresence({
  seed = "idle-presence",
  duration = 5.4,
  amount = 0.22,
  halo = true,
  still = false,
  className,
  style,
  children,
  ...props
}: IdlePresenceProps) {
  /* detuned period — same value server and client, forever */
  const swing = (hashSeed(seed) * 2 - 1) * amount;
  const period = Math.round(duration * (1 + swing) * 100) / 100;
  const clock: CSSProperties = {
    ["--bone-d" as string]: `${period}s`,
  };

  return (
    <div
      className={cn("relative inline-flex", !still && "living-idle", className)}
      style={{ ...clock, ...style }}
      {...props}
    >
      {children}
      {halo && (
        <span
          aria-hidden
          className="idle-halo"
          style={{ ["--bone-d" as string]: `${(period * 1.44).toFixed(2)}s` }}
        />
      )}
    </div>
  );
}
