/* SelfImpulse motion system. All rights reserved. */

/* Shared spin phase for every looping indicator.
   Starting every infinite CSS loop at the document timeline's origin puts all
   instances of one animation in phase; spinners scrolled or clipped out of
   view get `data-offscreen`, which their CSS uses to pause. Upstream wired
   this as a Solid directive (`onCleanup`); here the cleanup is explicit and a
   React `useSpinPhase` ref callback wraps it. */

import { useCallback, useEffect, useRef } from "react";

type PinnableAnimation = {
  startTime: CSSNumberish | null;
  playState?: AnimationPlayState;
  effect: { getTiming(): EffectTiming; target?: Element | null } | null;
};

// Coalesce resize, visibility and animationstart callbacks into one pass per frame so bursts of mounting or scrolling
// spinners flush style at most once instead of once per spinner or per bubbling child animation.
const pending = new Set<Element>();

let frame = 0;

export function schedulePin(el: Element): void {
  if (el.hasAttribute("data-offscreen")) return;
  pending.add(el);

  if (frame) return;

  if (typeof requestAnimationFrame === "undefined") {
    flushPending();

    return;
  }

  frame = requestAnimationFrame(flushPending);
}

export function flushPending(): void {
  frame = 0;
  const targets = [...pending].filter((el) => el.isConnected && !el.hasAttribute("data-offscreen"));
  pending.clear();

  if (targets.length === 0) return;

  if (targets.length > 1 && typeof document !== "undefined" && document.getAnimations) {
    const owned = new Set(targets);
    pinAnimations(document.getAnimations().filter((animation) => isInsideAny(animationTarget(animation), owned)));

    return;
  }

  targets.forEach((target) => pinSpinPhase(target));
}

function animationTarget(animation: Animation): Element | null {
  const effect = animation.effect;

  if (!effect || !("target" in effect)) return null;

  return effect.target instanceof Element ? effect.target : null;
}

function isInsideAny(node: Element | null, roots: ReadonlySet<Element>): boolean {
  let current = node;

  while (current) {
    if (roots.has(current)) return true;
    current = current.parentElement;
  }

  return false;
}

// ResizeObserver delivers after style and layout but before paint, so a spinner that mounts or leaves `display: none`
// (which restarts its CSS animation) paints its first frame already in phase.
const resize =
  typeof ResizeObserver === "undefined"
    ? undefined
    : new ResizeObserver((entries) => entries.forEach((entry) => schedulePin(entry.target)));

// Spinners scrolled or clipped out of view, under a `display: none` or `content-visibility: hidden` ancestor, or sized
// to nothing get `data-offscreen`, which their CSS uses to pause. Coming back, they resume and re-pin to the shared
// phase. Toggle every attribute first so style writes are never interleaved with `getAnimations()` reads.
const visibility =
  typeof IntersectionObserver === "undefined"
    ? undefined
    : new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          entry.target.toggleAttribute("data-offscreen", !entry.isIntersecting);
        });
        entries.forEach((entry) => {
          if (entry.isIntersecting) schedulePin(entry.target);
        });
      });

/** Attach to a looping indicator: shares one phase and pauses while hidden. Returns the detach. */
export function observeSpinPhase(el: Element): () => void {
  const onStart = () => schedulePin(el);
  resize?.observe(el);
  visibility?.observe(el);
  // Turning reduced motion back off or reordering DOM restarts the animation without resizing anything.
  el.addEventListener("animationstart", onStart);

  return () => {
    pending.delete(el);
    el.removeEventListener("animationstart", onStart);
    resize?.unobserve(el);
    visibility?.unobserve(el);
  };
}

/** React ref callback form of `observeSpinPhase`. */
export function useSpinPhase<T extends Element>(): (el: T | null) => void {
  const attached = useRef<T | null>(null);
  const detach = useRef<(() => void) | null>(null);

  const ref = useCallback((el: T | null) => {
    if (el === attached.current) return;
    detach.current?.();
    detach.current = null;
    attached.current = el;

    if (el) detach.current = observeSpinPhase(el);
  }, []);

  useEffect(
    () => () => {
      detach.current?.();
      detach.current = null;
      attached.current = null;
    },
    [],
  );

  return ref;
}

// Starting every infinite loop at the document timeline's origin puts all instances of one animation in phase.
// Check cheap properties first so already-pinned or paused animations never allocate an EffectTiming dictionary.
export function pinSpinPhase(el: {
  getAnimations?(options?: GetAnimationsOptions): PinnableAnimation[];
}): void {
  if (typeof el.getAnimations !== "function") return;
  pinAnimations(el.getAnimations({ subtree: true }));
}

function pinAnimations(animations: readonly PinnableAnimation[]): void {
  animations.forEach((animation) => {
    if (animation.startTime === 0 || animation.playState === "paused") return;

    if (animation.effect?.getTiming().iterations !== Infinity) return;
    animation.startTime = 0;
  });
}

/** Drop queued pins and the scheduled frame (window teardown / tests). */
export function resetSpinPhase(): void {
  pending.clear();

  if (frame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
  frame = 0;
}
