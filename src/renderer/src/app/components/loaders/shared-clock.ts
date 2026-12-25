"use client";

/* ============================================================================
   SHARED CLOCK — one animation loop for every frame-driven loader
   ----------------------------------------------------------------------------
   A loader that steps through frames in JavaScript must not own a
   requestAnimationFrame loop: twenty running rows would mean twenty loops.
   Subscribers at the same frame rate share one loop, the loop advances a
   single frame counter, and every listener hears the same tick. When the last
   subscriber leaves, the loop stops and clears itself (an idle renderer
   requests no frames). CSS-driven loaders do not use this at all - the
   compositor already runs them on one clock.

   Reduced motion is the caller's decision: pass `enabled: false` and the hook
   stays on frame 0 - a static, legible state - with no subscription at all.
   ========================================================================= */

import { useEffect, useState } from "react";

export type ClockListener = (frame: number) => void;

interface ClockLoop {
  raf: number | null;
  /** Timestamp of the last emitted frame; -Infinity before the first. */
  last: number;
  frame: number;
  listeners: Set<ClockListener>;
}

/** One loop per frame rate, shared by every subscriber at that rate. */
const loops = new Map<number, ClockLoop>();

/** Frame rates are whole numbers 1..120; anything else resolves to `fallback`. */
export function clampFps(fps: number, fallback = 24): number {
  if (!Number.isFinite(fps)) return fallback;
  return Math.min(120, Math.max(1, Math.round(fps)));
}

function loopFor(fps: number): ClockLoop {
  let loop = loops.get(fps);
  if (!loop) {
    loop = { raf: null, last: Number.NEGATIVE_INFINITY, frame: 0, listeners: new Set() };
    loops.set(fps, loop);
  }
  return loop;
}

function step(fps: number, loop: ClockLoop, now: number): void {
  /* schedule first: a listener that unsubscribes everything still leaves a
     handle for the cleanup below to cancel */
  loop.raf = requestAnimationFrame((next) => step(fps, loop, next));
  if (loop.listeners.size === 0) return;
  const interval = 1000 / fps;
  if (loop.last === Number.NEGATIVE_INFINITY) {
    loop.last = now;
  } else {
    const elapsed = now - loop.last;
    if (elapsed < interval) return;
    /* catch up in whole frames without drifting past the next boundary */
    loop.last = now - (elapsed % interval);
  }
  loop.frame += 1;
  for (const listener of [...loop.listeners]) listener(loop.frame);
}

/**
 * Join the shared loop at `fps`. Returns the unsubscribe.
 * The first subscriber starts the loop; the last one to leave stops it.
 * Without requestAnimationFrame (a non-browser context) this is a no-op.
 */
export function subscribeSharedClock(fps: number, listener: ClockListener): () => void {
  if (typeof requestAnimationFrame !== "function") return () => {};
  const rate = clampFps(fps);
  const loop = loopFor(rate);
  loop.listeners.add(listener);
  if (loop.raf === null) {
    loop.raf = requestAnimationFrame((now) => step(rate, loop, now));
  }
  return () => {
    loop.listeners.delete(listener);
    if (loop.listeners.size > 0) return;
    if (loop.raf !== null) cancelAnimationFrame(loop.raf);
    loop.raf = null;
    loop.last = Number.NEGATIVE_INFINITY;
    loop.frame = 0;
    loops.delete(rate);
  };
}

/** How many listeners currently share the loop at `fps` (diagnostics/tests). */
export function sharedClockSubscribers(fps: number): number {
  return loops.get(clampFps(fps))?.listeners.size ?? 0;
}

/** Stop every loop and forget all listeners (window teardown / tests). */
export function resetSharedClock(): void {
  for (const loop of loops.values()) {
    if (loop.raf !== null) cancelAnimationFrame(loop.raf);
    loop.listeners.clear();
    loop.raf = null;
    loop.last = Number.NEGATIVE_INFINITY;
    loop.frame = 0;
  }
  loops.clear();
}

/**
 * The shared frame counter for one component. `enabled: false` (the reduced
 * motion state) returns 0 and never subscribes, so a still loader costs
 * nothing per frame.
 */
export function useSharedClock(fps = 24, enabled = true): number {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    return subscribeSharedClock(fps, setFrame);
  }, [fps, enabled]);
  return enabled ? frame : 0;
}
