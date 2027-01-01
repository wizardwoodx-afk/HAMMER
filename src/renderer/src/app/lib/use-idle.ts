import { useEffect, useRef, useState } from "react";

/**
 * SelfImpulse - idle detection.
 *
 * After `delay` ms without pointer, keyboard or wheel activity, ambient
 * loops (aurora drift, particle fields) can stop spending frames on an
 * empty room. Any activity re-arms the timer and clears the flag.
 */

const DEFAULT_IDLE_DELAY = 60_000;

export function useIdle(delay: number = DEFAULT_IDLE_DELAY): boolean {
  const [idle, setIdle] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const clearTimer = (): void => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const arm = (): void => {
      clearTimer();
      setIdle(false);
      timerRef.current = window.setTimeout((): void => {
        timerRef.current = null;
        setIdle(true);
      }, delay);
    };

    const events = ["pointermove", "pointerdown", "keydown", "wheel"] as const;
    events.forEach((event) => {
      window.addEventListener(event, arm, { passive: true });
    });
    arm();

    return () => {
      events.forEach((event) => {
        window.removeEventListener(event, arm);
      });
      clearTimer();
    };
  }, [delay]);

  return idle;
}
