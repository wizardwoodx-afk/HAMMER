/* SelfImpulse motion system. All rights reserved. */

/* The reduced-motion source of truth, merged with this app's own mechanism.
   Priority, highest first:
     1. <html data-motion-mode="reduced|full"> - the app's Motion setting,
        painted by resolveMotion()/paintMotion() (lib/motion.ts) and read by
        useAppReducedMotion() (lib/use-app-reduced-motion.ts).
     2. The operating system's prefers-reduced-motion media query.
     3. false.
   The attribute name and the "full" value are app-specific. The hook at the
   bottom mirrors useAppReducedMotion() without its framer-motion dependency,
   so loaders can share one subscription. */

import { useSyncExternalStore } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";

let source: typeof matchMedia | undefined;

let result: MediaQueryList | undefined;

const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of listeners) listener();
};

function media(): MediaQueryList | undefined {
  const match = globalThis.matchMedia;

  if (!match) return undefined;

  if (source !== match) {
    result?.removeEventListener("change", notify);
    source = match;
    result = match(QUERY);

    if (listeners.size > 0) result.addEventListener("change", notify);
  }

  return result;
}

/** The app's Motion setting, when it has been painted on the document. */
function override(): boolean | undefined {
  const value = globalThis.document?.documentElement.getAttribute("data-motion-mode");

  if (value === "reduced") return true;

  if (value === "full") return false;

  return undefined;
}

let attribute: MutationObserver | undefined;

export const prefersReducedMotion = (): boolean => override() ?? media()?.matches ?? false;

/**
 * Subscribe to changes of either source. SSR-safe, and still watches the
 * attribute when the runtime has no matchMedia at all.
 */
export function observeReducedMotion(listener: () => void): () => void {
  const preference = media();

  if (listeners.size === 0) {
    preference?.addEventListener("change", notify);

    if (globalThis.document && globalThis.MutationObserver) {
      attribute = new MutationObserver(notify);
      attribute.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion-mode"] });
    }
  }
  listeners.add(listener);

  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    result?.removeEventListener("change", notify);
    attribute?.disconnect();
    attribute = undefined;
  };
}

/**
 * React source of truth for loaders. Same answers as
 * useAppReducedMotion(): the app's setting wins, the OS preference is the
 * fallback when no setting is painted.
 */
export function useReducedMotionMode(): boolean {
  return useSyncExternalStore(
    (onChange) => observeReducedMotion(onChange),
    () => prefersReducedMotion(),
    () => false,
  );
}
