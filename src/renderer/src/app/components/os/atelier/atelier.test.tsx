import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MiniBars, ProgressOrbit } from "./data-viz";
import { TiltSurface } from "./motion";
import { QuickDock } from "./quick-dock";

/* ============================================================================
   ATELIER (round seventeen) — the new components keep their contracts:
   charts speak their numbers, the orbit clamps, the tilt answers the
   pointer with custom properties, and the dock is real navigation.
   ========================================================================= */

describe("MiniBars", () => {
  it("speaks the series and marks today and the peak", () => {
    render(
      <MiniBars
        values={[2, 5, 5, 1]}
        label="Sessions per day"
        labels={["Mon", "Tue", "Wed", "Thu"]}
        todayIndex={3}
      />,
    );
    expect(screen.getByRole("img", { name: /Mon: 2, Tue: 5, Wed: 5, Thu: 1/ })).toBeTruthy();
    expect(screen.getAllByText("5")).toHaveLength(2);
  });

  it("renders nothing without numbers", () => {
    const { container } = render(<MiniBars values={[]} label="Empty" />);
    expect(container.firstChild).toBeNull();
  });
});

describe("ProgressOrbit", () => {
  it("clamps the value and says it out loud", () => {
    render(<ProgressOrbit value={140} label="of the week gone" />);
    expect(screen.getByRole("img", { name: "100% of the week gone" })).toBeTruthy();
  });
});

describe("TiltSurface", () => {
  it("leans toward the pointer and springs home on leave", () => {
    render(
      <TiltSurface>
        <span>slab</span>
      </TiltSurface>,
    );
    const slab = screen.getByText("slab").parentElement as HTMLElement;
    slab.getBoundingClientRect = () =>
      ({ width: 100, height: 50, x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 50, toJSON: () => ({}) }) as DOMRect;
    fireEvent.pointerMove(slab, { pointerType: "mouse", clientX: 90, clientY: 20 });
    expect(slab.style.getPropertyValue("--tilt-y")).not.toBe("");
    expect(slab.style.getPropertyValue("--glare-opacity")).toBe("1");
    fireEvent.pointerLeave(slab);
    expect(slab.style.getPropertyValue("--tilt-y")).toBe("0deg");
    expect(slab.style.getPropertyValue("--glare-opacity")).toBe("0");
  });
});

describe("QuickDock", () => {
  it("is labelled navigation with four real actions", () => {
    render(<QuickDock />);
    expect(screen.getByRole("navigation", { name: "Quick actions" })).toBeTruthy();
    for (const name of ["New chat", "Agents", "Desk", "Live"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
  });
});
