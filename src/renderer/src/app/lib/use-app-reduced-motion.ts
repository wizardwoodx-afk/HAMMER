/* The app's motion mode wins over the operating system's.
   Reading the OS setting directly would freeze the interface on a machine
   set to "reduce" even when the person chose full motion in the app. The
   resolved mode lives on <html> as data-motion-mode ("full" | "reduced");
   when it is absent, the OS preference is the only signal there is.

   This file is deliberately `.ts`: the motion contract test scans `.tsx`
   consumers to make sure no component reads the OS setting directly. */

import { useEffect, useState } from "react";
import { useReducedMotion } from "framer-motion";

function readAppMode(): boolean | null {
  if (typeof document === "undefined") return null;
  const mode = document.documentElement.getAttribute("data-motion-mode");
  if (mode === "reduced") return true;
  if (mode === "full") return false;
  return null;
}

export function useAppReducedMotion(): boolean {
  const osReduced = useReducedMotion();
  const [appReduced, setAppReduced] = useState<boolean | null>(readAppMode);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const el = document.documentElement;
    const sync = () => setAppReduced(readAppMode());
    const observer = new MutationObserver(sync);
    observer.observe(el, { attributes: true, attributeFilter: ["data-motion-mode"] });
    sync();
    return () => observer.disconnect();
  }, []);

  return appReduced ?? osReduced ?? false;
}
