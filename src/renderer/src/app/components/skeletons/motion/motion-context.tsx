"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   BoneMotionProvider / useBoneMotion
   ----------------------------------------------------------------------------
   One reduced-motion decision for the whole skeleton system. The provider
   reads the app's motion mode ONCE (OS query + the person's own switch) and
   hands every bone a boolean through context, so a screen with three hundred
   bones carries one observer instead of three hundred.

   Outside a provider, useBoneMotion() falls back to a synchronous read of the
   same signals: the `data-motion-mode` attribute the shell paints, then the
   OS query (one cached MediaQueryList). It is not reactive there, but it is
   never wrong at mount, and it costs no subscriptions.

   `true` means motion is allowed. Bones still keep their own `living` prop:
   that one means "detune the clock", this one means "animate at all".
   ========================================================================= */

const BoneMotionContext = createContext<boolean | null>(null);

export function BoneMotionProvider({ children }: { children: ReactNode }) {
  const reduced = useAppReducedMotion();
  return (
    <BoneMotionContext.Provider value={!reduced}>
      {children}
    </BoneMotionContext.Provider>
  );
}

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";
let systemQuery: MediaQueryList | null | undefined;

/** Synchronous, non-reactive read for subtrees with no provider. */
function motionReducedNow(): boolean {
  if (typeof document === "undefined") return false;
  const mode = document.documentElement.getAttribute("data-motion-mode");
  if (mode === "reduced") return true;
  if (mode === "full") return false;
  if (systemQuery === undefined) {
    systemQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia(REDUCE_QUERY)
        : null;
  }
  return systemQuery?.matches ?? false;
}

/** True when bone motion may animate. */
export function useBoneMotion(): boolean {
  const provided = useContext(BoneMotionContext);
  if (provided !== null) return provided;
  return !motionReducedNow();
}
