import { afterEach, describe, expect, it } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "./dropdown-menu"

afterEach(() => {
  cleanup()
  document.documentElement.removeAttribute("data-motion-mode")
})

function renderMenu(): void {
  render(
    <DropdownMenu>
      <DropdownMenuTrigger>Open menu</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Rename</DropdownMenuItem>
        <DropdownMenuItem>Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

async function openMenu(): Promise<HTMLElement> {
  const trigger = screen.getByRole("button", { name: "Open menu" })
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
  fireEvent.click(trigger)
  return screen.findByRole("menu")
}

describe("DropdownMenu motion", () => {
  it("arrives and leaves with the panel language, on both states", async () => {
    renderMenu()
    const menu = await openMenu()

    expect(menu.getAttribute("data-menu-motion")).toBe("panel")
    expect(menu.getAttribute("data-menu-stagger")).toBe("6")
    expect(menu.className).toContain("data-[state=open]:animate-in")
    expect(menu.className).toContain("data-[state=open]:fade-in-0")
    expect(menu.className).toContain("data-[state=open]:duration-[180ms]")
    expect(menu.className).toContain("data-[state=closed]:animate-out")
    expect(menu.className).toContain("data-[state=closed]:fade-out-0")
    expect(menu.className).toContain("data-[state=closed]:duration-[130ms]")

    /* Every measured side is pre-wired, because Radix only reports the side
       after it has placed the panel. */
    for (const side of ["top", "right", "bottom", "left"]) {
      expect(menu.className).toContain(`data-[state=open]:data-[side=${side}]:`)
      expect(menu.className).toContain(`data-[state=closed]:data-[side=${side}]:`)
    }
    expect(menu.className).toContain("origin-[var(--menu-origin,center)]")
    expect(menu.style.getPropertyValue("--menu-stagger-step")).toBe("24ms")
  })

  it("reveals rows in a capped cascade and highlights them in 120ms", async () => {
    renderMenu()
    const menu = await openMenu()

    expect(menu.className).toContain("[&>*]:animate-in")
    expect(menu.className).toContain("[&>*:nth-child(2)]:[--menu-stagger-index:1]")

    const row = screen.getByRole("menuitem", { name: "Rename" })
    expect(row.getAttribute("data-menu-motion")).toBe("row")
    expect(row.className).toContain("transition-colors")
    expect(row.className).toContain("duration-[120ms]")
    expect(row.className).not.toMatch(/translate|scale|rotate/)
  })

  it("keeps only the crossfade when motion is reduced", async () => {
    document.documentElement.setAttribute("data-motion-mode", "reduced")
    renderMenu()
    const menu = await openMenu()

    expect(menu.getAttribute("data-menu-motion")).toBe("still")
    expect(menu.getAttribute("data-menu-stagger")).toBe("none")
    expect(menu.className).toContain("data-[state=open]:fade-in-0")
    expect(menu.className).toContain("data-[state=closed]:fade-out-0")
    expect(menu.className).not.toContain("slide-in-from")
    expect(menu.className).not.toContain("slide-out-to")
    expect(menu.className).not.toContain("nth-child")
    expect(menu.style.getPropertyValue("--menu-stagger-step")).toBe("")
  })

  it("still opens and closes as a plain menu", async () => {
    renderMenu()
    await openMenu()
    expect(screen.getAllByRole("menuitem")).toHaveLength(2)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
    expect(screen.queryByRole("menu")).toBeNull()
  })
})
