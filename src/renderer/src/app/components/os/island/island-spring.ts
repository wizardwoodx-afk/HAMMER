/* ============================================================================
   ISLAND · SPRING ENGINE (round eighteen)
   ----------------------------------------------------------------------------
   The Dynamic Island does not resize — it springs. Width, height and
   corner radius are each a damped harmonic oscillator chasing a target:

       x'' = -k (x - target) - c x'      k = ω²,  c = 2ζω,  ω = 2π / response

   Two tokens, measured from Apple's own feel (and verified by independent
   desktop-island implementations):

     expand    response 450ms, ζ 0.75 — the capsule grows with a whisper of
               overshoot (~2.8%) and settles soft
     collapse  response 360ms, ζ 0.86 — contraction is firmer, barely
               passing its target

   Integration is semi-implicit Euler at substeps of at most 1/240s, so the
   motion is frame-rate independent. Retargeting mid-flight preserves both
   position and velocity — an interrupted morph redirects instead of
   restarting, which is the single detail that makes the island feel like
   Apple hardware instead of a CSS transition.
   ========================================================================= */

import { useEffect, useRef, useState } from "react";
import { motionIsReduced } from "@/lib/motion/reduced";

export interface SpringToken {
  /** natural period in seconds — smaller is snappier */
  response: number;
  /** damping fraction (1 = critically damped, <1 = overshoot) */
  damping: number;
}

export const ISLAND_EXPAND: SpringToken = { response: 0.45, damping: 0.75 };
export const ISLAND_COLLAPSE: SpringToken = { response: 0.36, damping: 0.86 };

const MAX_SUBSTEP = 1 / 240;

export class SpringAxis {
  value: number;
  velocity = 0;
  target: number;
  token: SpringToken = ISLAND_EXPAND;

  constructor(initial: number) {
    this.value = initial;
    this.target = initial;
  }

  /** Retarget without touching value/velocity — momentum carries over. */
  setTarget(target: number, token: SpringToken = ISLAND_EXPAND): void {
    this.target = target;
    this.token = token;
  }

  /** Advance by dt seconds. Returns true when settled on the target. */
  step(dt: number): boolean {
    const omega = (2 * Math.PI) / this.token.response;
    const k = omega * omega;
    const c = 2 * this.token.damping * omega;
    let remain = Math.min(dt, 0.1);
    while (remain > 0) {
      const h = Math.min(remain, MAX_SUBSTEP);
      const accel = -k * (this.value - this.target) - c * this.velocity;
      this.velocity += accel * h;
      this.value += this.velocity * h;
      remain -= h;
    }
    if (Math.abs(this.value - this.target) < 0.01 && Math.abs(this.velocity) < 0.05) {
      this.value = this.target;
      this.velocity = 0;
      return true;
    }
    return false;
  }

  get settled(): boolean {
    return this.value === this.target && this.velocity === 0;
  }
}

export interface IslandSize {
  w: number;
  h: number;
  r: number;
}

/**
 * Drive a capsule's width/height/radius on springs. Growing axes ride the
 * expand token, shrinking axes the collapse token — decided per retarget,
 * exactly like the measured Apple behaviour. Reduced motion snaps.
 */
export function useIslandSpring(target: IslandSize): IslandSize {
  const axes = useRef<{ w: SpringAxis; h: SpringAxis; r: SpringAxis } | null>(null);
  if (!axes.current) {
    axes.current = {
      w: new SpringAxis(target.w),
      h: new SpringAxis(target.h),
      r: new SpringAxis(target.r),
    };
  }
  const [size, setSize] = useState<IslandSize>(target);
  const frame = useRef(0);

  useEffect(() => {
    const a = axes.current!;
    if (motionIsReduced()) {
      a.w.value = a.w.target = target.w;
      a.h.value = a.h.target = target.h;
      a.r.value = a.r.target = target.r;
      a.w.velocity = a.h.velocity = a.r.velocity = 0;
      setSize({ ...target });
      return;
    }
    const pick = (axis: SpringAxis, next: number) =>
      axis.setTarget(next, next >= axis.value ? ISLAND_EXPAND : ISLAND_COLLAPSE);
    pick(a.w, target.w);
    pick(a.h, target.h);
    pick(a.r, target.r);

    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const doneW = a.w.step(dt);
      const doneH = a.h.step(dt);
      const doneR = a.r.step(dt);
      setSize({ w: a.w.value, h: a.h.value, r: a.r.value });
      if (!(doneW && doneH && doneR)) {
        frame.current = requestAnimationFrame(tick);
      }
    };
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, [target.w, target.h, target.r]);

  return size;
}
