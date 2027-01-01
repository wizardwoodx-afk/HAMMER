"use client";

/* ============================================================================
   SELFIMPULSE — TRANSITION TOKENS · THE EASING LAW
   ----------------------------------------------------------------------------
   One easing vocabulary for the entire foundry. Never use framer-motion's
   default "easeInOut" strings — always these tokens. Durations stay SHORT:
   premium motion is fast, confident, and never keeps the user waiting.
   ========================================================================= */

/** Snappy — default for most things. Fast out, decisive settle. */
export const EASE_SNAPPY = [0.2, 0.8, 0.2, 1] as const;

/** Smooth — fades and color shifts. Material, unhurried, soft landing. */
export const EASE_SMOOTH = [0.4, 0, 0.2, 1] as const;

/** Swift — decisive moves with a long tail. Slides, curtains, shears. */
export const EASE_SWIFT = [0.55, 0.06, 0.45, 0.95] as const;

/* Durations — seconds, locked to the master motion ladder:
   press 100ms · hover/exit 150ms · enter/base 200ms · slow 400ms. */
export const DUR_PRESS = 0.1;
export const DUR_FAST = 0.15;
export const DUR_BASE = 0.2;
export const DUR_SLOW = 0.4;
/** One menu row's own clock (menus, flyouts): 260ms ease-out. */
export const DUR_ROW = 0.26;
/** Icon/label crossfade inside one persistent button (spec 04): 120ms. */
export const DUR_CROSSFADE = 0.12;

/** Soft spring — presence changes. Barely any overshoot, quick settle. */
export const SPRING_SOFT = { type: "spring", stiffness: 320, damping: 30 } as const;

/** Bouncy spring — playful confirmations and status morphs. Small overshoot. */
export const SPRING_BOUNCY = { type: "spring", stiffness: 420, damping: 24 } as const;

/* ——— physics springs (mass 1) ——— */

/** Snappy — presses, toggles, segmented thumbs. ~4% overshoot, settles ~296ms. */
export const SPRING_SNAPPY = { type: "spring", stiffness: 500, damping: 32, mass: 1 } as const;

/** Smooth — panels, dialogs, layout shifts, tab indicators. ~0.4% overshoot, ~270ms. */
export const SPRING_SMOOTH = { type: "spring", stiffness: 300, damping: 30, mass: 1 } as const;

/** Gentle — large surfaces and charts. Near-critical, never showy. */
export const SPRING_GENTLE = { type: "spring", stiffness: 120, damping: 20, mass: 1 } as const;

/* ============================================================================
   SI-MOTION TOKENS — the loader / skeleton / entrance system
   ----------------------------------------------------------------------------
   Additive layer mirroring the archived v1.0.0 motion rack in spirit
   (archive: tokens.css durations + linear() springs, easings.ts curves),
   adapted to this app's duration scale. CSS twins live as `--si-motion-*`
   / `--si-ease-*` vars in components/loaders/motion-loaders.css — keep the
   two in step. These are for boot skeletons, pending controls and
   determinate progress; live working-status words stay on FadeGlowText.
   ========================================================================= */

/** Duration steps by intent (ms). Master ladder: instant 100 / fast 150 /
    base 200 / slow 300 / cinema 500 (complex reveals only). */
export const MOTION_DUR_MS = {
  instant: 100,
  fast: 150,
  normal: 200,
  slow: 300,
  cinema: 500,
} as const;

export type MotionDurationKey = keyof typeof MOTION_DUR_MS;

/** Ambient loop periods (ms). Loops stay on linear/cubic-bezier clocks:
    skeleton breathe 1.8s (spec window 1.6-2.0s), spinner 0.8s, typing dots
    1.2s, indeterminate progress 2s. `shimmer` is the legacy large-media
    fallback period only — skeletons breathe, they never sweep. */
export const MOTION_LOOP_MS = {
  shimmer: 1900,
  breathe: 1800,
  spin: 800,
  pulseDot: 1200,
  progressSlide: 2000,
} as const;

/** Timing gates (anti-flicker) for every async state. Under the delay the
    loader never appears; once shown, the minimum display holds so a fast
    response cannot flash a loader off within one frame. */
export const LOADER_TIMING = {
  /** wait this long before showing a spinner/loader */
  showDelayMs: 200,
  /** once shown, keep it for at least this long */
  minDisplayMs: 400,
  /** skeletons: same delay, longer floor, and a ceiling before error/retry */
  skeletonDelayMs: 200,
  skeletonMinVisibleMs: 500,
  skeletonMaxMs: 5000,
  /** skeleton breathe period (ease-in-out) */
  breatheMs: 1800,
} as const;

/** Interaction ladder (ms): press 100 · hover/focus 150 · toggle/entrance
    200 · standard 300. Under 400ms everything reads instant. */
export const INTERACTION_MS = {
  press: 100,
  hover: 150,
  focus: 150,
  toggle: 200,
  entrance: 200,
  standard: 300,
} as const;

/** Swift-out — entrances and progress fills. Archive: cubic-bezier(0.22, 1, 0.36, 1). */
export const SI_EASE_SWIFT_OUT = [0.22, 1, 0.36, 1] as const;

/** Swift-in-out — ambient sweeps. Archive: cubic-bezier(0.65, 0, 0.35, 1). */
export const SI_EASE_SWIFT_IN_OUT = [0.65, 0, 0.35, 1] as const;

/** Magnet — press/pull overshoot. Archive: cubic-bezier(0.3, 0.9, 0.38, 1.12). */
export const SI_EASE_MAGNET = [0.3, 0.9, 0.38, 1.12] as const;

/**
 * CSS-string easings (for style props and CSS vars, not framer-motion).
 * The linear() springs are the archive rack verbatim: sampled damped
 * harmonic responses — smooth (overdamped), snap (critical), pop
 * (underdamped), bounce (trampoline).
 */
export const SI_EASE_CSS = {
  swiftOut: "cubic-bezier(0.22, 1, 0.36, 1)",
  swiftInOut: "cubic-bezier(0.65, 0, 0.35, 1)",
  magnet: "cubic-bezier(0.3, 0.9, 0.38, 1.12)",
  springSmooth:
    "linear(0, 0.0036 1.2%, 0.0285 3.9%, 0.103 8.2%, 0.238 13.4%, 0.45 20.5%, 0.66 27.7%, 0.812 34.5%, 0.915 41.3%, 0.972 48.5%, 0.998 55.9%, 1.007 63.6%, 1.004 71.6%, 1.001 80.2%, 1)",
  springSnap:
    "linear(0, 0.0084 1.9%, 0.0353 4.5%, 0.0937 8.2%, 0.1704 12.5%, 0.2765 17.7%, 0.4275 24.5%, 0.5898 31.6%, 0.7297 39%, 0.8427 46.6%, 0.9228 54.3%, 0.9728 62.1%, 0.9963 69.9%, 1.0018 77.7%, 0.9999 85.5%, 1)",
  springPop:
    "linear(0, 0.0131 1.5%, 0.071 4.7%, 0.1745 9.1%, 0.3194 14.7%, 0.5013 21.7%, 0.6764 29.2%, 0.8102 36.6%, 0.9032 43.4%, 0.9598 49.6%, 0.9885 55.2%, 1.0141 61.1%, 1.0216 67.4%, 1.0144 73.9%, 1.0046 80.7%, 0.9992 87.5%, 1)",
  springBounce:
    "linear(0, 0.0144 1.4%, 0.0593 3.9%, 0.1366 7.3%, 0.2499 11.9%, 0.3947 17.4%, 0.5528 23.7%, 0.6862 30%, 0.7871 35.9%, 0.8587 41.4%, 0.9062 46.6%, 0.9367 51.6%, 0.9581 56.6%, 0.9819 61.8%, 1.0086 67.2%, 1.0241 72.4%, 1.0268 77.2%, 1.0178 81.6%, 1.0058 85.8%, 0.9984 89.8%, 0.9988 93.6%, 1)",
} as const;

/** Default stagger step for CSS entrances (ms per index). Cascades cap at
    six rows: 6 × 40ms = 240ms, so long lists never trail. */
export const STAGGER_STEP_MS = 40;

/** Stagger ceiling (ms) — every index past it starts together. */
export const STAGGER_CAP_MS = 240;

/**
 * Capped stagger delay for item `index`: base + min(index × step, cap).
 * Negative, fractional and NaN indices resolve safely (base only).
 */
export function staggerDelayMs(
  index: number,
  opts?: { stepMs?: number; capMs?: number; baseMs?: number },
): number {
  const stepMs = opts?.stepMs ?? STAGGER_STEP_MS;
  const capMs = opts?.capMs ?? STAGGER_CAP_MS;
  const baseMs = opts?.baseMs ?? 0;
  if (!Number.isFinite(index) || index <= 0) return baseMs;
  return baseMs + Math.min(Math.floor(index) * stepMs, Math.max(0, capMs));
}

/** Clamp a progress fraction to 0..1; NaN/non-finite resolves to 0. */
export function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
