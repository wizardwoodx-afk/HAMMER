/* ============================================================================
   THE FOLD — the column and the page change rooms in one photograph
   ----------------------------------------------------------------------------
   Folding or unfolding the column changes the width of two elements at once.
   Rather than reflow live content every frame (the width law forbids it), one
   View Transition holds two photographs and shell.css only slides and clips
   them. The document is marked for the length of the transition, so the names
   exist nowhere else and every other view transition is untouched.

   Floors: no API, the app's reduced motion, the OS asking for less motion, a
   server — the plain switch every OS always had.
   ========================================================================= */
import { flushSync } from "react-dom";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { motionIsReduced } from "./reduced";

interface ViewTransitionDocument {
  startViewTransition?: (update: () => void) => { finished: Promise<void> };
}

/** No transition outlives this; the marks come off even if one never reports. */
const LIMIT_MS = 1200;

/** Fold or unfold the column as one view transition. */
export function toggleSidebarViewed(): void {
  const next = !useSelfImpulse.getState().railExpanded;
  const doc = typeof document === "undefined" ? undefined : (document as Document & ViewTransitionDocument);
  const osReduced =
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!doc?.startViewTransition || motionIsReduced() || osReduced) {
    useSelfImpulse.getState().setRailExpanded(next);
    return;
  }
  const root = doc.documentElement;
  root.dataset.navTransition = "";
  root.dataset.navFold = next ? "unfold" : "fold";
  const unmark = () => {
    delete root.dataset.navTransition;
    delete root.dataset.navFold;
  };
  const limit = setTimeout(unmark, LIMIT_MS);
  const done = () => {
    clearTimeout(limit);
    unmark();
  };
  try {
    const transition = doc.startViewTransition(() => {
      flushSync(() => useSelfImpulse.getState().setRailExpanded(next));
    });
    void transition.finished.then(done, done);
  } catch {
    done();
    useSelfImpulse.getState().setRailExpanded(next);
  }
}
