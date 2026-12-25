import { createElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { HomeModule } from "./index";

/* ============================================================================
   Personal home is ONE composition: the object (mark + wordmark), the
   activity disclosure, and the composer dock. The old first screen reserved
   hero space it never filled - the watermark floated alone in the middle and
   "Year in activity" sat half a screen below it. These pin the structure that
   replaced it: one object, one arrangement, activity adjacent to the dock.
   ========================================================================= */

function mount(): HTMLElement {
  render(createElement(TooltipProvider, null, createElement(HomeModule)));
  return document.body;
}

beforeAll(() => {
  /* happy-dom's Web Animations implementation rejects the animation's
     finished promise when a motion component unmounts mid-flight, which
     Vitest reports as an unhandled error. A no-op driver keeps the
     mount/unmount quiet without changing what the components render (the
     same guard module-mount.test.tsx uses). */
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value: () =>
      ({
        cancel() {},
        finish() {},
        play() {},
        pause() {},
        onfinish: null,
        finished: Promise.resolve(),
      }) as unknown as Animation,
  });
});

beforeEach(() => {
  /* personal home: the composition under test */
  useSelfImpulse.setState({ composerMode: "chat" });
});

afterEach(() => cleanup());

describe("home composition", () => {
  it("draws the object exactly once: one mark, one wordmark", () => {
    mount();
    const brands = document.querySelectorAll("[data-home-brand]");
    expect(brands).toHaveLength(1);
    const brand = brands[0] as HTMLElement;
    /* Round three's wakeful mark is nine beads, not a single glyph. */
    expect(brand.querySelectorAll(".si-beads > span")).toHaveLength(9);
    expect(brand.querySelectorAll("[data-home-brand] .si-beads")).toHaveLength(1);
    expect(brand.textContent?.trim()).toBe("SelfImpulse");
  });

  it("keeps the activity in the object's arrangement, adjacent to the composer dock", () => {
    mount();
    const dock = screen.getByLabelText("Composer dock");
    const scroll = dock.previousElementSibling as HTMLElement;
    /* the dock is the very next zone after the scroll region */
    expect(scroll.nextElementSibling).toBe(dock);

    const arrangement = scroll.querySelector(
      "[data-home-arrangement]",
    ) as HTMLElement;
    expect(arrangement).toBeTruthy();
    /* the arrangement is the last content of the scroll region */
    expect(scroll.lastElementChild?.lastElementChild).toBe(arrangement);

    /* the object leads the arrangement... */
    expect(arrangement.firstElementChild?.hasAttribute("data-home-brand")).toBe(
      true,
    );
    /* ...and the activity is its last stop: below it is only the dock */
    const trigger = within(arrangement).getByRole("button", {
      name: /Year in activity/,
    });
    expect(arrangement.lastElementChild?.contains(trigger)).toBe(true);
  });

  it("gives the activity trigger a real 32px target", () => {
    mount();
    const trigger = screen.getByRole("button", { name: /Year in activity/ });
    expect(trigger.className).toContain("h-8");
  });
});
