"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/* ============================================================================
   SESSION MODULE — the two-press interrupt
   ----------------------------------------------------------------------------
   One Escape arms the interrupt for a short window (the composer says so);
   a second Escape inside it confirms. The arm expires on its own so a stray
   Escape never leaves the next one primed. The confirm callback rides a ref:
   callers re-create it every render, and a changing callback must never
   re-arm or restart the window.
   ========================================================================= */

/** how long the armed state waits for its confirming press */
export const INTERRUPT_ARM_MS = 5000;

export interface InterruptArm {
  /** true between the first and the confirming press */
  armed: boolean;
  /** one press: arms the first time, confirms the second */
  request: () => void;
  /** forget an arm without confirming (dialog opened, stream ended) */
  disarm: () => void;
}

export function useInterruptArm(
  onConfirm: () => void,
  windowMs: number = INTERRUPT_ARM_MS,
): InterruptArm {
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const confirmRef = useRef(onConfirm);

  useEffect(() => {
    confirmRef.current = onConfirm;
  });

  const disarm = useCallback(() => {
    armedRef.current = false;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setArmed(false);
  }, []);

  const request = useCallback(() => {
    if (armedRef.current) {
      disarm();
      confirmRef.current();
      return;
    }
    armedRef.current = true;
    setArmed(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      armedRef.current = false;
      setArmed(false);
    }, windowMs);
  }, [disarm, windowMs]);

  /* an arm never outlives the surface that owns it */
  useEffect(() => disarm, [disarm]);

  return { armed, request, disarm };
}
