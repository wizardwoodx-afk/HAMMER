"use client";

import { forwardRef, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion, type Transition } from "framer-motion";
import { Button } from "@/components/ui/button";
import type { Tour, TourStep } from "./tour-types";

/* ============================================================================
   SELFIMPULSE — Tour spotlight
   ----------------------------------------------------------------------------
   The optics of a guided walk: the page dims, a hole opens around the step's
   target, and a small card floats beside it with the copy and the controls.
   Geometry is measured, never guessed — the target's rect is read from the
   live DOM and re-read on window resize, on a fixed retry schedule while the
   routed module's skeleton dwells and its surface animates in. A step whose
   target never lands (hidden, unmounted, or a selector that matches nothing)
   settles as a centered, untethered card — the documented fallback, never a
   crash. The card prefers the right of the target, flips left, then below,
   then above, then clamps — deterministic, no jitter.
   ========================================================================= */

/* ——— geometry vocabulary ——— */

/** The four numbers that describe a hole in the dim. Viewport coordinates. */
interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** Where a floating card sits. Viewport coordinates. */
interface CardPos {
  x: number;
  y: number;
}

/* ——— the retry schedule ———
   The launcher routes a step's module the moment the step commits; the
   module outlet then dwells on the target module's mirror skeleton for
   ~260ms before the real surface mounts and animates in. The spotlight
   measures on this fixed schedule instead of blocking the walk on a timer:
   the first tick serves same-module steps inside a blink, the later ticks
   span the skeleton dwell, and the give-up marker is where the untethered
   fallback commits. Every state transition happens inside the timers — the
   effect body only schedules. Deterministic: no polling, no randomness. */

const MEASURE_DELAYS_MS = [16, 126, 246, 386, 506] as const;
const MEASURE_GIVE_UP_MS = 600;

/** A target must be at least this big on both axes to be a spotlight hole —
    display:none twins and zero-size stragglers are skipped, and a selector
    matching nothing visible resolves to null (the untethered fallback). */
const MIN_TARGET_SIZE = 8;

/** The hole morphs between steps on the house's calm clock. */
const HOLE_TRANSITION: Transition = { duration: 0.26, ease: "easeOut" };

/** The dim fades a touch faster than it morphs — out before the eye moves. */
const DIM_EXIT: Transition = { duration: 0.18, ease: "easeOut" };

/** Everything Tab may land on inside the card. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/* ——— target resolution (pure DOM, defensive) ——— */

/** First element matching the selector that has a real on-screen rect. */
function resolveVisibleTarget(selector: string): HTMLElement | null {
  let found: HTMLElement | null = null;
  try {
    document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      if (found) return;
      const r = el.getBoundingClientRect();
      if (r.width >= MIN_TARGET_SIZE && r.height >= MIN_TARGET_SIZE) found = el;
    });
  } catch {
    /* a malformed selector is data's mistake, not the operator's — the
       step simply renders untethered instead of crashing the walk */
  }
  return found;
}

/** The rect of a live element, as the four numbers the hole animates. */
function rectOf(el: HTMLElement): Rect | null {
  /* a detached element measures all zeros — treat it as gone */
  if (!el.isConnected) return null;
  const r = el.getBoundingClientRect();
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

/* ——— card placement (pure, deterministic) ——— */

const CARD_GAP = 12;
const VIEWPORT_MARGIN = 16;

/**
 * Where the card floats: prefer the right of the target, flip left, then
 * below, then above, then clamp into the viewport. Same inputs, same output —
 * the card never shuffles between frames.
 */
function computeCardPosition(
  rect: Rect,
  cardW: number,
  cardH: number,
): CardPos {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clampX = (x: number) =>
    Math.min(Math.max(x, VIEWPORT_MARGIN), Math.max(VIEWPORT_MARGIN, vw - cardW - VIEWPORT_MARGIN));
  const clampY = (y: number) =>
    Math.min(Math.max(y, VIEWPORT_MARGIN), Math.max(VIEWPORT_MARGIN, vh - cardH - VIEWPORT_MARGIN));

  const rightX = rect.left + rect.width + CARD_GAP;
  if (rightX + cardW <= vw - VIEWPORT_MARGIN) {
    return { x: rightX, y: clampY(rect.top) };
  }
  const leftX = rect.left - cardW - CARD_GAP;
  if (leftX >= VIEWPORT_MARGIN) {
    return { x: leftX, y: clampY(rect.top) };
  }
  const belowY = rect.top + rect.height + CARD_GAP;
  if (belowY + cardH <= vh - VIEWPORT_MARGIN) {
    return { x: clampX(rect.left), y: belowY };
  }
  const aboveY = rect.top - cardH - CARD_GAP;
  if (aboveY >= VIEWPORT_MARGIN) {
    return { x: clampX(rect.left), y: aboveY };
  }
  /* nothing fits cleanly — clamp, below-biased */
  return { x: clampX(rect.left), y: clampY(belowY) };
}

/* ————————————————————————————————————————————————————————
   The spotlight
   ———————————————————————————————————————————————————————— */

export function TourSpotlight({
  tour,
  index,
  onBack,
  onNext,
  onFinish,
  onSkip,
}: {
  tour: Tour;
  /** the zero-based step; the launcher guarantees it is in range */
  index: number;
  onBack: () => void;
  onNext: () => void;
  onFinish: () => void;
  onSkip: () => void;
}) {
  const step: TourStep = tour.steps[index] ?? tour.steps[0]!;
  const total = tour.steps.length;
  const isLast = index === total - 1;

  /* ——— the hole — null means untethered: full dim, centered card ——— */
  const [hole, setHole] = useState<Rect | null>(null);
  /** which step the current hole was measured for — a hole only tethers
      its own step; a stale rect may linger for dim continuity, never for
      card placement (the card waits for a fresh resolve) */
  const [resolvedId, setResolvedId] = useState<string | null>(null);
  const [pos, setPos] = useState<CardPos | null>(null);
  const targetRef = useRef<HTMLElement | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  /* ——— focus: seized for the walk, handed back to its opener on the way out
     (finish and skip call this before clearing; unmount is the safety net) ——— */
  const returnFocus = useCallback(() => {
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener?.isConnected) opener.focus();
  }, []);

  useLayoutEffect(() => {
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    /* the layer takes focus while a targeted step is still measuring, so Tab
       can never wander into the app behind the dim */
    rootRef.current?.focus();
    return () => returnFocus();
  }, [returnFocus]);

  /* ——— Tab is trapped in the card for as long as the walk is mounted ——— */
  useEffect(() => {
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      /* during a step transition two cards can coexist; the newest is the
         live one (it is the last dialog in the layer) */
      const dialogs = rootRef.current?.querySelectorAll<HTMLElement>('[role="dialog"]');
      const card = dialogs && dialogs.length > 0 ? dialogs[dialogs.length - 1] : null;
      if (!card) {
        e.preventDefault();
        rootRef.current?.focus();
        return;
      }
      const focusables = Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE));
      const first = focusables[0] ?? card;
      const last = focusables[focusables.length - 1] ?? card;
      const active = document.activeElement;
      if (!card.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && (active === first || active === card)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onTab, true);
    return () => window.removeEventListener("keydown", onTab, true);
  }, []);

  /* the card stays hidden while a targeted step is still measuring, then
     enters with the hole — one clean entrance, never a jump from center */
  const cardReady = !step.target || resolvedId === step.id;
  const tethered = step.target != null && hole != null && resolvedId === step.id;

  /* ——— measure: on step change (scheduled), and on window resize ——— */
  useEffect(() => {
    targetRef.current = null;
    const target = step.target;

    /* untethered-by-design: the only job is retiring any stale hole so the
       dim runs full — one tick later, from the callback, never a cascade */
    if (!target) {
      const retire = window.setTimeout(() => setHole(null), 16);
      return () => clearTimeout(retire);
    }

    let resolved = false;
    const attempt = () => {
      /* every tick re-reads the selector — an early hit sets the hole, the
         later hits re-confirm it, correcting any rect measured mid-animation */
      const el = resolveVisibleTarget(target);
      if (!el) return;
      resolved = true;
      targetRef.current = el;
      setResolvedId(step.id);
      setHole(rectOf(el));
    };
    const timers = MEASURE_DELAYS_MS.map((ms) => window.setTimeout(attempt, ms));
    const giveUp = window.setTimeout(() => {
      if (resolved) return;
      /* the documented fallback — the target never landed, so the step
         settles untethered: hole cleared, card centered, walk unbroken */
      setResolvedId(step.id);
      setHole(null);
    }, MEASURE_GIVE_UP_MS);
    return () => {
      for (const t of timers) clearTimeout(t);
      clearTimeout(giveUp);
    };
    /* steps live in module-scope tour constants — identity is stable */
  }, [step]);

  /* ——— resize: re-measure the resolved element, never re-resolve ——— */
  useEffect(() => {
    const onResize = () => {
      const el = targetRef.current;
      setHole(el ? rectOf(el) : null);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  /* ——— the keyboard: Esc skips, arrows walk — attached while mounted,
      never firing while the operator types or while a foreign overlay
      (a dialog or menu that is not this walk) owns the keys ——— */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName.toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable) {
          return;
        }
        const dialog = target.closest('[role="dialog"], [role="menu"]');
        if (dialog && (!rootRef.current || !rootRef.current.contains(dialog))) return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        returnFocus();
        onSkip();
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        if (isLast) {
          returnFocus();
          onFinish();
        } else onNext();
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (index > 0) onBack();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, isLast, onBack, onNext, onFinish, onSkip, returnFocus]);

  /* ——— card placement: measured and placed before the browser paints ——— */
  useLayoutEffect(() => {
    const card = cardRef.current;
    /* measure-then-position inside a layout effect is the one sanctioned
       synchronous setState (React's own tooltip pattern): the card is
       measured where it sits and placed where it belongs in the same
       paint, so it never flashes at the wrong spot. */
     
    setPos(
      tethered && hole && card
        ? computeCardPosition(hole, card.offsetWidth, card.offsetHeight)
        : null,
    );
    /* re-run when the step's copy (card size), the hole, or the tether move */
  }, [tethered, hole, step.id]);

  /* click on the dim advances the walk; the card stops the propagation */
  const advance = () => {
    if (isLast) {
      returnFocus();
      onFinish();
    } else onNext();
  };

  /* leaving the walk always hands focus back to whatever opened it */
  const skip = () => {
    returnFocus();
    onSkip();
  };

  return (
    /* the layer: fixed over everything except toasts, in the palette's
       z family — clicks anywhere but the card mean "continue" */
    <div
      ref={rootRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 cursor-default outline-none"
      onClick={advance}
    >
      {/* ——— the dim: four panels around the hole, or one full wash when
          untethered — pixel-identical coverage, so the swap never flickers ——— */}
      {hole ? (
        <>
          <motion.div
            className="absolute inset-x-0 top-0 bg-background/70"
            animate={{ height: hole.top }}
            exit={{ opacity: 0 }}
            transition={HOLE_TRANSITION}
          />
          <motion.div
            className="absolute inset-x-0 bottom-0 bg-background/70"
            animate={{ top: hole.top + hole.height }}
            exit={{ opacity: 0 }}
            transition={HOLE_TRANSITION}
          />
          <motion.div
            className="absolute bottom-0 left-0 top-0 bg-background/70"
            animate={{ width: hole.left }}
            exit={{ opacity: 0 }}
            transition={HOLE_TRANSITION}
          />
          <motion.div
            className="absolute bottom-0 right-0 top-0 bg-background/70"
            animate={{ left: hole.left + hole.width }}
            exit={{ opacity: 0 }}
            transition={HOLE_TRANSITION}
          />
        </>
      ) : (
        <motion.div
          className="absolute inset-0 bg-background/70"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={DIM_EXIT}
        />
      )}

      {/* ——— the hole: transparent, ringed, morphing between targets ——— */}
      <AnimatePresence>
        {hole && (
          <motion.div
            key="tour-hole"
            className="pointer-events-none absolute rounded-xl ring-2 ring-ring/40 ring-offset-4 ring-offset-background"
            initial={{ opacity: 0 }}
            animate={{
              opacity: 1,
              top: hole.top,
              left: hole.left,
              width: hole.width,
              height: hole.height,
            }}
            exit={{ opacity: 0 }}
            transition={HOLE_TRANSITION}
          />
        )}
      </AnimatePresence>

      {/* ——— the card: fades in with an 8px rise, once per step ——— */}
      <AnimatePresence>
        {cardReady && (
          <motion.div
            key={step.id}
            className="pointer-events-none absolute inset-0 z-10"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
          >
            {tethered && pos ? (
              <div className="absolute" style={{ left: pos.x, top: pos.y }}>
                <TourCard
                  ref={cardRef}
                  step={step}
                  counter={index + 1}
                  total={total}
                  isLast={isLast}
                  onBack={onBack}
                  onPrimary={advance}
                  onSkip={skip}
                />
              </div>
            ) : (
              <div className="flex h-full items-center justify-center px-4">
                <TourCard
                  ref={cardRef}
                  step={step}
                  counter={index + 1}
                  total={total}
                  isLast={isLast}
                  onBack={onBack}
                  onPrimary={advance}
                  onSkip={skip}
                />
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The card — counter, copy, and the three controls
   ———————————————————————————————————————————————————————— */

/* the card's props — the spotlight owns the step, the card owns the copy */
interface TourCardProps {
  step: TourStep;
  counter: number;
  total: number;
  isLast: boolean;
  onBack: () => void;
  onPrimary: () => void;
  onSkip: () => void;
}

const TourCard = forwardRef<HTMLDivElement, TourCardProps>(function TourCard(
  { step, counter, total, isLast, onBack, onPrimary, onSkip },
  ref,
) {
  const primaryRef = useRef<HTMLButtonElement>(null);

  /* the primary control takes focus per step — Enter continues, arrows walk */
  useEffect(() => {
    primaryRef.current?.focus();
  }, []);

  return (
    <motion.div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={`${step.title} — step ${counter} of ${total}`}
      tabIndex={-1}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      onClick={(e) => e.stopPropagation()}
      className="pointer-events-auto w-[calc(100vw-2rem)] max-w-xs rounded-2xl border border-border bg-card p-4 shadow-lg"
    >
      <p className="flex items-center gap-2">
        <span className="inline-flex items-center rounded-[var(--shape-control)] bg-secondary/60 px-2 py-0.5 text-[length:var(--t-11)] font-medium tabular-nums text-muted-foreground">
          {counter} of {total}
        </span>
        <span className="truncate text-[length:var(--t-11)] font-medium text-muted-foreground">
          {isLast ? "the last step" : "guided walk"}
        </span>
      </p>

      <h2 className="mt-2.5 text-sm font-semibold tracking-tight text-foreground">
        {step.title}
      </h2>
      <p className="mt-1.5 text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
        {step.body}
      </p>

      <div className="mt-4 flex items-center justify-between gap-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={onSkip}
          aria-label="Skip the tour"
          className="h-7 px-2.5 text-[length:var(--t-12)] text-muted-foreground hover:text-foreground"
        >
          Skip
        </Button>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={onBack}
            disabled={counter <= 1}
            className="h-7 px-3 text-[length:var(--t-12)]"
          >
            Back
          </Button>
          <Button
            ref={primaryRef}
            variant="default"
            size="sm"
            onClick={onPrimary}
            className="h-7 px-3 text-[length:var(--t-12)]"
          >
            {step.cta ?? (isLast ? "Finish" : "Next")}
          </Button>
        </div>
      </div>
    </motion.div>
  );
});
