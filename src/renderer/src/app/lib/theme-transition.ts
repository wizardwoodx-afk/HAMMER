/* ============================================================================
   SELFIMPULSE — Theme transition
   ----------------------------------------------------------------------------
   The surface never snaps. Two doors to the same living swap, tried in
   order:
   1. the wave — the View Transitions API washes the new surface out of the
      point last touched. Its edge is soft, like light reaching across a
      wall, and the old surface dims a little as it is overtaken (the mask
      rides ::view-transition-new(root) through --si-wave);
   2. the crossfade glaze — for browsers without the API, `theme-fade`
      rides <html> for half a second while every color-carrying property
      glides at once (see THEME FADE in globals.css).
   The two are mutually exclusive on purpose: a view-transition snapshot
   taken mid-CSS-transition would capture the old colors and hollow out
   the bloom. Reduced motion (or no preference at all) simply gets the
   instant switch, which is the same thing it always did.

   THE QUIET FRAME: a swap is one style recalc, not a thousand little
   animations. Hundreds of elements in this app carry colour transitions
   (hover fades, row settles, pill presses); the instant data-theme flips,
   every one of them would start its own paint-bound transition underneath
   the snapshot and keep restyling the live tree for the whole bloom. So
   the swap lays `data-theme-swapping` on <html> from a style element
   injected here: transition-property goes to none for the swap's
   duration, the new snapshot captures the final colours in one paint,
   and the bloom animates a still page. The global sheets are untouched.
   ========================================================================= */

/** the last point a human touched — the bloom's origin */
let lastPointer: { x: number; y: number } | null = null;

if (typeof window !== "undefined") {
  /* pointerdown, not click: works for buttons, tiles, drag gestures —
     anything with a pointer event. Keyboard-only operators fall back to
     the center of the viewport (a dignified bloom from nowhere). */
  window.addEventListener(
    "pointerdown",
    (e) => {
      lastPointer = { x: e.clientX, y: e.clientY };
    },
    { passive: true, capture: true },
  );
}

interface ViewTransitionLike {
  ready: Promise<void>;
  finished: Promise<void>;
  skipTransition: () => void;
}

interface ViewTransitionDocument {
  startViewTransition?: (cb: () => void) => ViewTransitionLike;
}

/* ——— the bloom's geometry (pure) ————————————————————————————————— */

/** The circle radius that guarantees full coverage from the origin. */
export function revealRadius(
  x: number,
  y: number,
  width: number,
  height: number,
): number {
  return Math.hypot(Math.max(x, width - x), Math.max(y, height - y));
}

/** Where the bloom starts: the last touch, else the middle of the viewport. */
export function bloomOrigin(
  pointer: { x: number; y: number } | null,
  width: number,
  height: number,
): { x: number; y: number } {
  return pointer ?? { x: Math.round(width / 2), y: Math.round(height / 2) };
}

/** The bloom's length in ms — shared by the animation and its backstop. */
export const BLOOM_DURATION_MS = 640;

/** How wide the wave's soft edge is, in px. globals.css draws it. */
export const WAVE_EDGE_PX = 220;

/* ——— the quiet frame ————————————————————————————————————————————
   Injected (never edited into a global sheet): while the attribute is on
   <html>, every descendant drops its transition-property. It rides in
   with the DOM mutation inside the transition's update callback, so the
   old snapshot is untouched and the new one is captured with transitions
   already off, then it leaves when the bloom does. */
const SWAP_ATTRIBUTE = "data-theme-swapping";
const SWAP_STYLE_ID = "theme-swap-quiet";
const SWAP_STYLE = `
  html[${SWAP_ATTRIBUTE}],
  html[${SWAP_ATTRIBUTE}] *,
  html[${SWAP_ATTRIBUTE}] *::before,
  html[${SWAP_ATTRIBUTE}] *::after {
    transition-property: none !important;
  }
`;

/** a skipped or never-settled transition may not clean up: hard floor */
const SWAP_BACKSTOP_MS = 3000;

/* only the newest swap may lift the quiet: a superseded transition's
   promises settle after its successor began, and must not clear it */
let swapGeneration = 0;
let swapBackstop: ReturnType<typeof setTimeout> | undefined;

function ensureSwapStyle(): void {
  if (document.getElementById(SWAP_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = SWAP_STYLE_ID;
  style.textContent = SWAP_STYLE;
  document.head.appendChild(style);
}

function beginSwap(): number {
  ensureSwapStyle();
  document.documentElement.setAttribute(SWAP_ATTRIBUTE, "");
  swapGeneration += 1;
  const generation = swapGeneration;
  window.clearTimeout(swapBackstop);
  swapBackstop = setTimeout(() => endSwap(generation), SWAP_BACKSTOP_MS);
  return generation;
}

function endSwap(generation: number): void {
  if (generation === 0 || generation !== swapGeneration) return;
  window.clearTimeout(swapBackstop);
  swapBackstop = undefined;
  document.documentElement.removeAttribute(SWAP_ATTRIBUTE);
}

/* ——— the crossfade glaze ———————————————————————————————————————
   `theme-fade` rides <html> for FADE_HOLD_MS; while it is present, every
   element's color-carrying properties transition (globals.css, THEME
   FADE). The hold is cleared and re-armed on every swap, so rapid cycling
   stays smooth — colors keep gliding from wherever they currently are,
   and the class always drops on the same schedule as the last change. */
const FADE_HOLD_MS = 500;
let fadeTimer: ReturnType<typeof setTimeout> | undefined;

function crossfadeApply(apply: () => void): void {
  const el = document.documentElement;
  if (typeof window === "undefined") {
    apply();
    return;
  }
  window.clearTimeout(fadeTimer);
  el.classList.add("theme-fade");
  apply();
  fadeTimer = setTimeout(() => {
    el.classList.remove("theme-fade");
    fadeTimer = undefined;
  }, FADE_HOLD_MS);
}

/**
 * Runs `apply` — the raw DOM mutation that swaps the surface — through
 * whichever door this browser opens: the touch-point bloom first, the
 * crossfade glaze second, the instant switch as the dignified floor.
 */
export function revealThemeChange(apply: () => void): void {
  if (typeof document === "undefined") return;

  const doc = document as Document & ViewTransitionDocument;
  const reduced =
    typeof window !== "undefined" &&
    (document.documentElement.getAttribute("data-motion-mode") === "reduced" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  if (reduced) {
    apply();
    return;
  }

  if (!doc.startViewTransition) {
    crossfadeApply(apply);
    return;
  }

  /* the transition must snapshot BEFORE the DOM mutates; the quiet frame
     rides in with the mutation so the old snapshot is untouched and the
     new one is captured with transitions already off */
  let generation = 0;
  let transition: ViewTransitionLike;
  try {
    transition = doc.startViewTransition(() => {
      generation = beginSwap();
      apply();
    });
  } catch {
    /* the browser refused the transition outright: the swap still happens */
    endSwap(generation);
    apply();
    return;
  }

  transition.ready
    .then(() => {
      /* geometry is read after both snapshots exist: no layout read on
         the update path itself */
      const { innerWidth: w, innerHeight: h } = window;
      const origin = bloomOrigin(lastPointer, w, h);
      const radius = revealRadius(origin.x, origin.y, w, h);
      const root = document.documentElement;
      root.style.setProperty("--si-wave-x", `${origin.x}px`);
      root.style.setProperty("--si-wave-y", `${origin.y}px`);
      const animation = root.animate(
        { "--si-wave": ["0px", `${radius + WAVE_EDGE_PX}px`] },
        {
          duration: BLOOM_DURATION_MS,
          easing: "cubic-bezier(0.45, 0.05, 0.25, 1)",
          fill: "forwards",
          pseudoElement: "::view-transition-new(root)",
        },
      );
      animation.finished
        .catch(() => {
          /* superseded by a newer swap */
        })
        .finally(() => endSwap(generation));
    })
    .catch(() => {
      /* the transition was skipped — the apply already happened */
      endSwap(generation);
    });

  /* the transition's own end is the outer bound: even a cancelled clip
     animation cannot leave the quiet frame on the page */
  transition.finished
    .catch(() => {
      /* skipped by a newer transition */
    })
    .finally(() => endSwap(generation));
}
