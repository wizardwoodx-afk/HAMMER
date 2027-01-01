/* ============================================================================
   useDelayedLoading — the wait-UX law for every in-service indicator
   ----------------------------------------------------------------------------
   Two rules, one hook:

     1. DELAY   A response that arrives fast must show NOTHING. The indicator
                only appears after `delayMs` (default 350ms) of continuous
                loading, so a 100ms load never flashes a spinner.
     2. HOLD    Once shown, the indicator stays for at least `minVisibleMs`
                (default 500ms) counted from the moment it appeared. A load
                that resolves 20ms after the spinner showed keeps it up until
                the hold elapses, so it never blinks out mid-paint.

   The hook returns whether the indicator should be on screen right now.
   It is renderer-agnostic: OsLoader / InlineActivity draw it, any other
   surface may too. Timers are pure setTimeout so tests drive them with
   fake timers, and every timer is cleaned up on unmount or on a new state.
   ========================================================================= */

import { useEffect, useState } from "react";

/** How long a response may take before any indicator appears. */
export const LOADER_DELAY_MS = 350;

/** Minimum time an indicator stays once it has appeared. */
export const LOADER_MIN_VISIBLE_MS = 500;

export interface DelayedLoadingOptions {
  /** Wait before showing the indicator, ms. Default 350. */
  delayMs?: number;
  /** Minimum time the indicator stays once shown, ms. Default 500. */
  minVisibleMs?: number;
}

/**
 * Whether a loading indicator should be visible for the current `loading`
 * state: hidden for fast work, held long enough to never flicker.
 *
 * ```tsx
 * const visible = useDelayedLoading(isLoading);
 * return visible ? <OsLoader label="Loading sessions" /> : null;
 * ```
 */
export function useDelayedLoading(
  loading: boolean,
  { delayMs = LOADER_DELAY_MS, minVisibleMs = LOADER_MIN_VISIBLE_MS }: DelayedLoadingOptions = {},
): boolean {
  const [visible, setVisible] = useState(false);
  const [held, setHeld] = useState(false);

  /* appear: only after the delay, and only while still loading */
  useEffect(() => {
    if (!loading || visible) return;
    const timer = setTimeout(() => setVisible(true), Math.max(0, delayMs));
    return () => clearTimeout(timer);
  }, [loading, visible, delayMs]);

  /* hold: once shown, start the minimum-visible clock */
  useEffect(() => {
    if (!visible) {
      setHeld(false);
      return;
    }
    const timer = setTimeout(() => setHeld(true), Math.max(0, minVisibleMs));
    return () => clearTimeout(timer);
  }, [visible, minVisibleMs]);

  /* hide: only when the work settled AND the hold has elapsed */
  useEffect(() => {
    if (!loading && visible && held) setVisible(false);
  }, [loading, visible, held]);

  return visible;
}
