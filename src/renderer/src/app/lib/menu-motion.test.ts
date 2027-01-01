import { describe, expect, it } from "vitest"

import {
  EASE_ENTER,
  EASE_EXIT,
  EASING_DIRECTION,
  MOTION_TOKEN,
  STAGGER_STEP_MS
} from "@renderer/motion/timing"

import {
  MENU_ROW_HIGHLIGHT_MS,
  MENU_SIDES,
  MENU_STAGGER_CAP,
  MENU_STAGGER_STEP_MS,
  MENU_TRAVEL_PX,
  menuContentMotion,
  menuPanelMotion,
  menuRowMotion,
  menuStaggerMotion,
  type MenuSide
} from "./menu-motion"

const STATES = ["open", "closed"] as const

/** The edge a panel arrives from / leaves toward, per measured side. */
const ENTER_EDGE: Record<MenuSide, string> = {
  top: "slide-in-from-bottom-[6px]",
  right: "slide-in-from-left-[6px]",
  bottom: "slide-in-from-top-[6px]",
  left: "slide-in-from-right-[6px]"
}

const EXIT_EDGE: Record<MenuSide, string> = {
  top: "slide-out-to-bottom-[6px]",
  right: "slide-out-to-left-[6px]",
  bottom: "slide-out-to-top-[6px]",
  left: "slide-out-to-right-[6px]"
}

const ORIGIN: Record<MenuSide, string> = {
  top: "bottom",
  right: "left",
  bottom: "top",
  left: "right"
}

function layoutFree(className: string): boolean {
  return (
    !/(?:^|\s)(?:w|h|min-w|min-h|max-w|max-h|m[trblxy]?|p[trblxy]?)-/.test(className) &&
    !className.includes("transition-all")
  )
}

describe("menu motion language", () => {
  it("keeps the tokens: 6px of travel, a 24ms step capped at six rows", () => {
    expect(MENU_TRAVEL_PX).toBe(6)
    expect(MENU_STAGGER_STEP_MS).toBe(STAGGER_STEP_MS)
    expect(MENU_STAGGER_STEP_MS).toBeGreaterThanOrEqual(20)
    expect(MENU_STAGGER_STEP_MS).toBeLessThanOrEqual(30)
    expect(MENU_STAGGER_CAP).toBe(6)

    for (const side of MENU_SIDES) {
      expect(ENTER_EDGE[side].endsWith(`-[${MENU_TRAVEL_PX}px]`)).toBe(true)
      expect(EXIT_EDGE[side].endsWith(`-[${MENU_TRAVEL_PX}px]`)).toBe(true)
      /* The exit goes back the way the entrance came: same edge, opposite verb. */
      expect(ENTER_EDGE[side].replace("slide-in-from", "")).toBe(
        EXIT_EDGE[side].replace("slide-out-to", "")
      )
    }
  })

  it("enters from the trigger edge on every side, decelerating", () => {
    for (const side of MENU_SIDES) {
      const motion = menuPanelMotion(side, "open")
      expect(motion.className).toContain(
        `data-[state=open]:data-[side=${side}]:${ENTER_EDGE[side]}`
      )
      expect(motion.className).toContain("data-[state=open]:animate-in")
      expect(motion.className).toContain("data-[state=open]:fade-in-0")
      expect(motion.className).not.toContain("slide-out-to")
      expect(motion.attributes["data-menu-motion"]).toBe("enter")
      expect(motion.attributes["data-menu-side"]).toBe(side)
    }
  })

  it("exits back toward the trigger edge on every side, accelerating", () => {
    for (const side of MENU_SIDES) {
      const motion = menuPanelMotion(side, "closed")
      expect(motion.className).toContain(
        `data-[state=closed]:data-[side=${side}]:${EXIT_EDGE[side]}`
      )
      expect(motion.className).toContain("data-[state=closed]:animate-out")
      expect(motion.className).toContain("data-[state=closed]:fade-out-0")
      expect(motion.className).not.toContain("slide-in-from")
      expect(motion.attributes["data-menu-motion"]).toBe("exit")
    }
  })

  it("points the transform origin at the trigger side", () => {
    for (const side of MENU_SIDES) {
      expect(menuPanelMotion(side, "open").style["--menu-origin"]).toBe(ORIGIN[side])
      expect(menuContentMotion().className).toContain(
        `data-[side=${side}]:[--menu-origin:${ORIGIN[side]}]`
      )
    }
    expect(menuContentMotion().className).toContain("origin-[var(--menu-origin,center)]")
  })

  it("takes both durations from the motion tokens, and the exit is shorter", () => {
    const enter = menuPanelMotion("right", "open").className
    const exit = menuPanelMotion("right", "closed").className

    expect(enter).toContain(`duration-[${MOTION_TOKEN.fast.ms}ms]`)
    expect(exit).toContain(`duration-[${MOTION_TOKEN.exit.ms}ms]`)
    expect(MOTION_TOKEN.exit.ms).toBeLessThan(MOTION_TOKEN.fast.ms)
  })

  it("uses the decelerating curve to enter and the accelerating curve to leave", () => {
    const enter = menuPanelMotion("bottom", "open").className
    const exit = menuPanelMotion("bottom", "closed").className

    expect(enter).toContain(`cubic-bezier(${EASE_ENTER.join(",")})`)
    expect(exit).toContain(`cubic-bezier(${EASE_EXIT.join(",")})`)
    expect(enter).not.toContain(`cubic-bezier(${EASE_EXIT.join(",")})`)
    expect(exit).not.toContain(`cubic-bezier(${EASE_ENTER.join(",")})`)

    /* The direction law from the token file: entrances go out, exits go in. */
    expect(EASING_DIRECTION.enter).toBe("out")
    expect(EASING_DIRECTION.exit).toBe("in")
  })

  it("composes every side for both states, with the cascade", () => {
    const content = menuContentMotion()

    for (const side of MENU_SIDES) {
      expect(content.className).toContain(`data-[state=open]:data-[side=${side}]:`)
      expect(content.className).toContain(`data-[state=closed]:data-[side=${side}]:`)
    }

    expect(content.className).toContain("[&>*]:animate-in")
    expect(content.className).toContain("[&>*]:fade-in-0")
    expect(content.className).toContain(
      `[&>*]:animation-duration-[${MOTION_TOKEN.instant.ms}ms]`
    )
    expect(content.className).toContain("[&>*:nth-child(2)]:[--menu-stagger-index:1]")
    expect(content.className).toContain("[&>*:nth-child(n+6)]:[--menu-stagger-index:5]")
    expect(content.style["--menu-stagger-step"]).toBe(`${MENU_STAGGER_STEP_MS}ms`)
    expect(content.attributes["data-menu-stagger"]).toBe("6")
  })

  it("caps the cascade at six rows", () => {
    const stagger = menuStaggerMotion()

    expect(stagger.className).toContain("min(var(--menu-stagger-index,0),6)")
    expect(stagger.className).toContain("[&>*:nth-child(n+6)]:[--menu-stagger-index:5]")
    expect(stagger.className).not.toContain("nth-child(7)")
  })

  it("reduces to an opacity crossfade: no travel, no cascade", () => {
    for (const side of MENU_SIDES) {
      for (const state of STATES) {
        const motion = menuPanelMotion(side, state, { reduced: true })
        expect(motion.className).not.toContain("slide-in-from")
        expect(motion.className).not.toContain("slide-out-to")
        expect(motion.className).not.toContain("zoom")
        expect(motion.attributes["data-menu-motion"]).toBe("still")
      }
    }

    expect(menuPanelMotion("right", "open", { reduced: true }).className).toContain(
      "data-[state=open]:fade-in-0"
    )
    expect(menuPanelMotion("right", "closed", { reduced: true }).className).toContain(
      "data-[state=closed]:fade-out-0"
    )

    const content = menuContentMotion({ reduced: true })
    expect(content.className).toContain("data-[state=open]:fade-in-0")
    expect(content.className).toContain("data-[state=closed]:fade-out-0")
    expect(content.className).not.toContain("slide-in-from")
    expect(content.className).not.toContain("slide-out-to")
    expect(content.className).not.toContain("nth-child")
    expect(content.className).not.toContain("--menu-stagger-index")
    expect(content.style).toEqual({})
    expect(content.attributes["data-menu-stagger"]).toBe("none")
    expect(menuStaggerMotion({ reduced: true }).className).toBe("")
  })

  it("moves only opacity and transform, never layout", () => {
    const surfaces = [
      ...MENU_SIDES.flatMap((side) =>
        STATES.flatMap((state) => [
          menuPanelMotion(side, state).className,
          menuPanelMotion(side, state, { reduced: true }).className
        ])
      ),
      menuContentMotion().className,
      menuContentMotion({ reduced: true }).className,
      menuStaggerMotion().className,
      menuRowMotion().className
    ]

    for (const className of surfaces) {
      expect(layoutFree(className)).toBe(true)
      expect(className).not.toContain("animate-bounce")
      expect(className).not.toContain("animate-pulse")
      expect(className).not.toContain("zoom")
    }
  })

  it("highlights a row with a 120ms colour transition, not a jump", () => {
    const row = menuRowMotion()

    expect(MENU_ROW_HIGHLIGHT_MS).toBe(120)
    expect(row.className).toContain("transition-colors")
    expect(row.className).toContain(`duration-[${MENU_ROW_HIGHLIGHT_MS}ms]`)
    expect(row.className).not.toMatch(/translate|scale|rotate/)
    expect(row.attributes["data-menu-motion"]).toBe("row")
  })
})
