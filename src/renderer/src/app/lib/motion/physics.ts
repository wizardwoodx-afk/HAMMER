/* ============================================================================
   SELFIMPULSE · Motion Physics (ANODIZED-04)
   ----------------------------------------------------------------------------
   Centralized physical constants for the entire interface. Every spatial
   transition is critically damped, GPU-composited (transform/opacity/clip-path),
   and 100% interruptible mid-flight.
   ========================================================================= */

export const SPRING_RAIL = {
  type: "spring" as const,
  stiffness: 440,
  damping: 34,
  mass: 0.75,
};

export const SPRING_SNAP = {
  type: "spring" as const,
  stiffness: 500,
  damping: 38,
  mass: 0.7,
};

export const EASE_EXPO: [number, number, number, number] = [0.19, 1, 0.22, 1];
export const EASE_OUT_CSS = "cubic-bezier(0.19, 1, 0.22, 1)";

export const DUR_PRESS_MS = 140;
export const DUR_MORPH_MS = 280;
export const STAGGER_STEP_S = 0.024;
export const STAGGER_CAP_S = 0.2;
