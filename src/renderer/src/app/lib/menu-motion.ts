/**
 * The motion language shared by the menu primitives.
 *
 * A menu arrives from its trigger and leaves back toward it. Radix measures
 * the side the panel actually landed on and publishes it as `data-side`, so
 * every rule here is bound to that attribute rather than guessed in React:
 *
 *   side     enter from        exit toward       transform-origin
 *   bottom   top    (-6px y)   top    (-6px y)   top
 *   top      bottom (+6px y)   bottom (+6px y)   bottom
 *   right    left   (-6px x)   left   (-6px x)   left
 *   left     right  (+6px x)   right  (+6px x)   right
 *
 * Rows inside a panel reveal in a short cascade (24ms apart, never more than
 * six rows). Only opacity and transform are ever animated - never width,
 * height, margin or padding - the entrance decelerates, the exit accelerates
 * and is shorter than the entrance, and nothing overshoots.
 *
 * Reduced motion keeps the crossfade and drops the travel and the cascade. The
 * decision arrives as an option (the component reads it from
 * `useAppReducedMotion`), so this module never touches a media query.
 *
 * WHY THE CLASS NAMES ARE WRITTEN OUT. Tailwind only emits a utility it can
 * find as a complete literal in the source, so every candidate below is
 * spelled in full rather than assembled from parts.
 * `menu-motion.test.ts` holds those literals against the motion tokens so
 * they cannot drift from `motion/timing.ts`.
 */
import { STAGGER_STEP_MS } from "@renderer/motion/timing"

/** How far a panel travels from its trigger edge. Small on purpose: the menu
 *  is leaving the trigger, not flying in from off screen. */
export const MENU_TRAVEL_PX = 6

/** The row cascade: the shared list step, capped much lower for menus. */
export const MENU_STAGGER_STEP_MS = STAGGER_STEP_MS
export const MENU_STAGGER_CAP = 6

/** Pointer/keyboard highlight on a row is a colour temperature, not motion. */
export const MENU_ROW_HIGHLIGHT_MS = 120

export const MENU_SIDES = ["top", "right", "bottom", "left"] as const
export type MenuSide = (typeof MENU_SIDES)[number]
export type MenuState = "open" | "closed"

export interface MenuMotionOptions {
  /** The app's resolved motion mode. Read it with `useAppReducedMotion`. */
  reduced?: boolean
}

export interface MenuMotionDescriptor {
  /** Tailwind utilities, every one a complete literal in this file. */
  className: string
  /** Inline custom properties the classes consume. */
  style: Record<string, string>
  /** Data attributes so a test (or the DOM) can see the decision. */
  attributes: Record<string, string>
}

/** The edge nearest the trigger, per side: the panel grows out of it. */
const SIDE_ORIGIN: Record<MenuSide, string> = {
  top: "bottom",
  right: "left",
  bottom: "top",
  left: "right"
}

/*
 * Panel entrance: fade + the 6px settle toward the trigger, on the decelerating
 * curve. Exit: fade + the same 6px back toward the trigger, accelerating, and
 * 50ms shorter. `fill-mode-forwards` keeps the last exit frame painted until
 * Radix unmounts the panel.
 */
const PANEL_ENTER =
  "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:duration-[180ms] data-[state=open]:ease-[cubic-bezier(0.23,1,0.32,1)]"

const PANEL_EXIT =
  "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-[130ms] data-[state=closed]:ease-[cubic-bezier(0.4,0,1,1)] data-[state=closed]:fill-mode-forwards"

const SIDE_ENTER: Record<MenuSide, string> = {
  top: "data-[state=open]:data-[side=top]:slide-in-from-bottom-[6px]",
  right: "data-[state=open]:data-[side=right]:slide-in-from-left-[6px]",
  bottom: "data-[state=open]:data-[side=bottom]:slide-in-from-top-[6px]",
  left: "data-[state=open]:data-[side=left]:slide-in-from-right-[6px]"
}

const SIDE_EXIT: Record<MenuSide, string> = {
  top: "data-[state=closed]:data-[side=top]:slide-out-to-bottom-[6px]",
  right: "data-[state=closed]:data-[side=right]:slide-out-to-left-[6px]",
  bottom: "data-[state=closed]:data-[side=bottom]:slide-out-to-top-[6px]",
  left: "data-[state=closed]:data-[side=left]:slide-out-to-right-[6px]"
}

const SIDE_ORIGIN_CLASS: Record<MenuSide, string> = {
  top: "data-[side=top]:[--menu-origin:bottom]",
  right: "data-[side=right]:[--menu-origin:left]",
  bottom: "data-[side=bottom]:[--menu-origin:top]",
  left: "data-[side=left]:[--menu-origin:right]"
}

const PANEL_ORIGIN = "origin-[var(--menu-origin,center)]"

/*
 * The row cascade. Every direct child of the panel fades in; its delay is its
 * position times the step, and the position stops growing at the cap. The
 * delay feeds `--tw-animation-delay` (what the `animate-in` shorthand reads)
 * so it never touches the row's own colour transition.
 */
const STAGGER_ROW =
  "[&>*]:animate-in [&>*]:fade-in-0 [&>*]:animation-duration-[100ms] [&>*]:fill-mode-backwards"

const STAGGER_DELAY =
  "[&>*]:[--tw-animation-delay:calc(min(var(--menu-stagger-index,0),6)*var(--menu-stagger-step))]"

const STAGGER_INDEX = [
  "[&>*:nth-child(2)]:[--menu-stagger-index:1]",
  "[&>*:nth-child(3)]:[--menu-stagger-index:2]",
  "[&>*:nth-child(4)]:[--menu-stagger-index:3]",
  "[&>*:nth-child(5)]:[--menu-stagger-index:4]",
  "[&>*:nth-child(n+6)]:[--menu-stagger-index:5]"
]

function tokens(className: string): string[] {
  return className.split(" ").filter(Boolean)
}

/**
 * One panel, for one measured side and one state. The class it returns is the
 * exact subset of `menuContentMotion` that applies while Radix reports that
 * side and state, which is what makes the table unit-testable.
 */
export function menuPanelMotion(
  side: MenuSide,
  state: MenuState,
  options: MenuMotionOptions = {}
): MenuMotionDescriptor {
  const reduced = options.reduced === true
  const open = state === "open"
  const parts = [open ? PANEL_ENTER : PANEL_EXIT, PANEL_ORIGIN]

  if (!reduced) parts.push(open ? SIDE_ENTER[side] : SIDE_EXIT[side])

  return {
    className: parts.join(" "),
    style: { "--menu-origin": SIDE_ORIGIN[side] },
    attributes: {
      "data-menu-motion": reduced ? "still" : open ? "enter" : "exit",
      "data-menu-side": side
    }
  }
}

/** The cascade applied to the panel's direct children. */
export function menuStaggerMotion(
  options: MenuMotionOptions = {}
): MenuMotionDescriptor {
  if (options.reduced === true) {
    return {
      className: "",
      style: {},
      attributes: { "data-menu-motion": "still" }
    }
  }

  return {
    className: [STAGGER_ROW, STAGGER_DELAY, ...STAGGER_INDEX].join(" "),
    style: { "--menu-stagger-step": `${MENU_STAGGER_STEP_MS}ms` },
    attributes: { "data-menu-stagger": String(MENU_STAGGER_CAP) }
  }
}

/**
 * Everything a menu panel needs: the entrance and exit for all four sides (the
 * side is only known once Radix has measured it), the origin that follows it,
 * and - unless motion is reduced - the row cascade.
 */
export function menuContentMotion(
  options: MenuMotionOptions = {}
): MenuMotionDescriptor {
  const reduced = options.reduced === true
  const classes = new Set<string>()

  for (const side of MENU_SIDES) {
    for (const state of ["open", "closed"] as const) {
      const panel = menuPanelMotion(side, state, options)
      for (const token of tokens(panel.className)) classes.add(token)
      for (const token of tokens(SIDE_ORIGIN_CLASS[side])) classes.add(token)
    }
  }

  const stagger = reduced ? null : menuStaggerMotion()
  if (stagger) for (const token of tokens(stagger.className)) classes.add(token)

  return {
    className: [...classes].join(" "),
    style: stagger?.style ?? {},
    attributes: {
      "data-menu-motion": reduced ? "still" : "panel",
      "data-menu-stagger": reduced ? "none" : String(MENU_STAGGER_CAP)
    }
  }
}

/**
 * One menu row. The highlight is a background-colour transition at the row's
 * own temperature - it never moves, grows or shifts the row, so opening a menu
 * cannot reflow the list underneath the pointer.
 */
export function menuRowMotion(): MenuMotionDescriptor {
  return {
    className: "transition-colors duration-[120ms]",
    style: {},
    attributes: { "data-menu-motion": "row" }
  }
}
