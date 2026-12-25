/**
 * The JS half of the motion tokens in styles.css.
 *
 * Framer Motion cannot read a custom property, so the numbers are mirrored here
 * instead of being re-invented per component. `timing.test.ts` fails if the two
 * files ever disagree — change a curve in one, the test makes you change it in
 * the other.
 *
 * ENTER decelerates: the interface looks like it heard you. EXIT accelerates: a
 * thing that has already been read gets out of the way faster than it arrived.
 * MOVE is symmetric, for travelling between two known places. HERO is the house
 * signature, reserved for the view switch and the send ripple.
 *
 * Which token goes where, in one pass:
 *   something answering a press      feedback + EASE_ENTER (or SPRING.feedback)
 *   something arriving               enter  + EASE_ENTER
 *   something leaving                exit   + EASE_EXIT
 *   something moving between places  move   + EASE_MOVE, or SPRING.move
 *   something with weight (panel)    surface + SPRING.surface
 *   a loop (breathing, a sweep)      its own duration, linear at constant speed,
 *                                    ease-in-out when it pulses — and it stops
 *                                    when the state it depicts is over or the
 *                                    row leaves the screen. See useOffscreenPause.
 *
 * Direction is not decoration. An entrance decelerates (ease-out): the thing
 * is already here, the curve only explains how it landed. A move between two
 * known places is symmetric (ease-in-out). Only a departure accelerates
 * (ease-in) — it has been read, and its job is to be gone. `EASING_DIRECTION`
 * records that law next to the curves so a reviewer can check it without
 * re-deriving it from the numbers.
 */
export type CubicBezier = [number, number, number, number]

export const EASE_ENTER: CubicBezier = [0.23, 1, 0.32, 1]
export const EASE_EXIT: CubicBezier = [0.4, 0, 1, 1]
export const EASE_MOVE: CubicBezier = [0.77, 0, 0.175, 1]
export const EASE_HERO: CubicBezier = [0.16, 1, 0.3, 1]

/**
 * The symmetric curve, for a pulse or a sweep that has to look even on both
 * halves — a wave, a breathe, an indeterminate progress rule.
 *
 * WHY IT IS A TOKEN AND NOT A LITERAL. `cubic-bezier(0.4, 0, 0.2, 1)` was written
 * out by hand in four places, and it is the one curve `timing.test.ts` could not
 * see, which is exactly how ~85 ungoverned transition sites ended up falling back
 * to it. It is a legitimate shape for a loop, so it stays — but as one governed
 * name, mirrored from `--ease-turn-soft` in `styles.css`. Change it
 * here and in the stylesheet together; the test fails if they disagree. The old
 * `motion/turnMotion.css` alias was never imported and was removed in F-21.
 */
export const EASE_TURN_SOFT: CubicBezier = [0.4, 0, 0.2, 1]

/**
 * The direction each curve is allowed to travel. `out` decelerates and is the
 * only shape an entrance may use; `in-out` is symmetric, for a move between two
 * places or a pulse that must look even on both halves; `in` accelerates and
 * belongs to departures alone. Never put an entrance on `in`.
 */
export const EASING_DIRECTION = {
  enter: 'out',
  hero: 'out',
  move: 'in-out',
  exit: 'in',
  loop: 'in-out'
} as const

export type EasingDirection = (typeof EASING_DIRECTION)[keyof typeof EASING_DIRECTION]

/** Seconds, because that is what the motion library takes. */
export const DURATION = {
  feedback: 0.1,
  enter: 0.18,
  pop: 0.2,
  surface: 0.25,
  exit: 0.13
} as const

/** Milliseconds, because that is what CSS takes. */
export const STAGGER_STEP_MS = 24
export const STAGGER_CAP = 8

/**
 * The mode crossing, mirrored from `--dur-mode` in styles.css (timing.test.ts
 * fails if the two disagree). It is the one duration in the file longer than
 * the interactive band, because it is the one transition that is meant to be
 * felt: crossing between the two modes changes what the agent IS.
 */
export const DUR_MODE_MS = 380

/**
 * ── The scale ──────────────────────────────────────────────────────────────
 *
 * One small set, chosen by how often an interaction happens rather than by
 * taste. Every number is the token the stylesheet already publishes; this file
 * is the JS half and `timing.test.ts` fails if the two disagree.
 *
 *   token    ms    band     where it is allowed
 *   instant  100   press    hover, press, focus, colour-only changes
 *   fast     180   toggle   dropdowns, menus, toggles, small arrivals
 *   base     250   overlay  modals, sheets, panels
 *   slow     380   overlay  the rare moment: crossing between the two modes
 *   exit     130   exit     anything leaving; always shorter than its entrance
 *
 * `MOTION_BAND_MS` is the ceiling per frequency band, never a target. A token
 * may sit at or under its band and must never exceed it; a modal that runs at
 * press speed is fine, a hover that runs at modal speed is not. Reduced motion
 * is routed separately: `motionDurationMs()` in `lib/motion.ts` returns 0 for
 * every token when the resolved mode is reduced.
 */
export const MOTION_BAND_MS = {
  /** Pointer feedback: hover, press, focus ring, colour-only changes. */
  press: 100,
  /** Menus, dropdowns, toggles, small surfaces. */
  toggle: 250,
  /** Modals, sheets, panels. */
  overlay: 400,
  /** Anything leaving: bounded by its entrance, not by frequency. */
  exit: 150
} as const

export type MotionBand = keyof typeof MOTION_BAND_MS

export type MotionToken = 'instant' | 'fast' | 'base' | 'slow' | 'exit'

export interface MotionTokenSpec {
  /** Milliseconds, the unit CSS takes. Framer Motion callers divide by 1000. */
  ms: number
  /** The frequency band this token may never exceed. */
  band: MotionBand
  /** One line: what this token is for. */
  use: string
}

export const MOTION_TOKEN: Record<MotionToken, MotionTokenSpec> = {
  instant: {
    ms: DURATION.feedback * 1000,
    band: 'press',
    use: 'hover, press, focus, colour-only changes'
  },
  fast: {
    ms: DURATION.enter * 1000,
    band: 'toggle',
    use: 'dropdowns, menus, toggles, small arrivals'
  },
  base: {
    ms: DURATION.surface * 1000,
    band: 'overlay',
    use: 'modals, sheets, panels'
  },
  slow: {
    ms: DUR_MODE_MS,
    band: 'overlay',
    use: 'the rare moment: crossing between modes'
  },
  exit: {
    ms: DURATION.exit * 1000,
    band: 'exit',
    use: 'anything leaving; always shorter than its entrance'
  }
}

/** Stable order for iteration and for a test that walks every token. */
export const MOTION_TOKENS = Object.keys(MOTION_TOKEN) as MotionToken[]

/** Milliseconds for a token. The reduced-motion answer lives in lib/motion.ts. */
export function motionTokenMs(token: MotionToken): number {
  return MOTION_TOKEN[token].ms
}

/**
 * REMOVED 2026-11-11: `MODE_FLIP_HOLD_MS`.
 *
 * It documented a timer that "App.tsx holds the hinge class on the slab" for.
 * No such timer exists: `App.tsx` remounts on a `key` change and a `si-surface-enter`
 * class, and never references this constant. A token that describes a mechanism
 * the code does not have is worse than no token, because the next reader trusts
 * it. The mode-crossing duration itself is `DUR_MODE_MS`; a hold timer, if one is
 * ever added, should be introduced together with its consumer.
 */

/** The duration/ease pairs, so a component picks an intent and not a number.
 *  An element animated with Framer Motion reads exactly what the stylesheet
 *  gives the same job in CSS; nothing free-styled per component drifts. */
export interface IntentTransition {
  duration: number
  ease: CubicBezier
}

export const TRANSITION: Record<
  'feedback' | 'enter' | 'exit' | 'pop' | 'surface' | 'move',
  IntentTransition
> = {
  feedback: { duration: DURATION.feedback, ease: EASE_ENTER },
  enter: { duration: DURATION.enter, ease: EASE_ENTER },
  exit: { duration: DURATION.exit, ease: EASE_EXIT },
  pop: { duration: DURATION.pop, ease: EASE_HERO },
  surface: { duration: DURATION.surface, ease: EASE_HERO },
  /* The symmetric curve now has an intent of its own: an element travelling
     between two known places (a segmented pill, a shared element). */
  move: { duration: DURATION.pop, ease: EASE_MOVE }
}

/**
 * ── Springs ────────────────────────────────────────────────────────────────
 *
 * A spring is only used where the motion has to survive an interrupt (a list
 * reflowing, a panel opening mid-gesture). Every one of them is critically
 * damped: damping = 2·√(stiffness·mass) is the fastest a spring reaches its
 * target without crossing it, so it lands and stays landed. Anything under that
 * ratio overshoots, and a rebound is not in this interface. Stiffness alone
 * decides how fast the thing feels; it is graded by weight, the way durations
 * are — a chip is lighter than a panel.
 */
export interface CriticalSpring {
  type: 'spring'
  stiffness: number
  damping: number
  mass: number
}

export function criticalSpring(stiffness: number, mass = 1): CriticalSpring {
  return {
    type: 'spring',
    stiffness,
    /* Ceil, never round: a damping a hair under critical still crosses the
       target, and a crossing is a bounce however small. */
    damping: Math.ceil(2 * Math.sqrt(stiffness * mass)),
    mass
  }
}

export const SPRING: Record<'feedback' | 'enter' | 'move' | 'surface', CriticalSpring> = {
  feedback: criticalSpring(700),
  enter: criticalSpring(380),
  move: criticalSpring(260),
  surface: criticalSpring(200)
}

/** Rows further apart than this did not arrive together, so they are not part
 *  of the same cascade and must not queue behind one another. */
const BATCH_WINDOW_MS = 80

/**
 * Turns a stream of first-sight ids into a batch position.
 *
 * A list that mounts as one batch gets 0, 1, 2 ... and cascades. A single row
 * joining a list that is already on screen gets 0 and appears the instant it
 * exists. The cap lives in CSS (--stagger-cap), so a forty-row list never still
 * trickling in after the reader has moved on.
 */
export function createBatchOrder(now: () => number = (): number => performance.now()): {
  positionFor: (id: string) => number
  reset: () => void
} {
  const positions = new Map<string, number>()
  let lastAt = Number.NEGATIVE_INFINITY
  let lastPosition = 0

  return {
    positionFor(id: string): number {
      const known = positions.get(id)
      if (known !== undefined) return known
      const at = now()
      lastPosition = at - lastAt <= BATCH_WINDOW_MS ? lastPosition + 1 : 0
      lastAt = at
      positions.set(id, lastPosition)
      return lastPosition
    },
    reset(): void {
      positions.clear()
      lastAt = Number.NEGATIVE_INFINITY
      lastPosition = 0
    }
  }
}

/**
 * The JS half of the CSS cascade: the same step, the same cap, in the seconds
 * Framer Motion takes. A batch that animates in JS must not trickle longer than
 * the one that animates in CSS next to it.
 */
export function cascadeDelay(index: number): number {
  return (Math.min(index, STAGGER_CAP) * STAGGER_STEP_MS) / 1000
}
