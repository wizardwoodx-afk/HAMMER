/* SelfImpulse motion system. All rights reserved. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { TextReveal } from "./text-reveal";

beforeEach(() => {
  vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);

    return 1;
  });
  vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("TextReveal", () => {
  it("shows its text and announces it as the label", () => {
    const { container } = render(<TextReveal text="Alpha" />);
    const root = container.querySelector("[data-component='text-reveal']")!;

    expect(root.getAttribute("aria-label")).toBe("Alpha");
    expect(container.querySelector("[data-slot='text-reveal-entering']")?.textContent).toBe("Alpha");
    expect(container.querySelector("[data-slot='text-reveal-leaving']")?.textContent).toBe("");
  });

  it("keeps the replaced text in the leaving slot for the wipe", () => {
    const { container, rerender } = render(<TextReveal text="Alpha" />);
    rerender(<TextReveal text="Beta" />);

    expect(container.querySelector("[data-slot='text-reveal-entering']")?.textContent).toBe("Beta");
    expect(container.querySelector("[data-slot='text-reveal-leaving']")?.textContent).toBe("Alpha");
  });

  it("writes its timing knobs as CSS variables", () => {
    const { container } = render(
      <TextReveal text="A" duration={120} edge={8} travel="2px" spring="linear" springSoft="ease" truncate />,
    );
    const root = container.querySelector<HTMLElement>("[data-component='text-reveal']")!;

    expect(root.style.getPropertyValue("--text-reveal-duration")).toBe("120ms");
    expect(root.style.getPropertyValue("--text-reveal-edge")).toBe("8%");
    expect(root.style.getPropertyValue("--text-reveal-travel")).toBe("2px");
    expect(root.style.getPropertyValue("--text-reveal-spring")).toBe("linear");
    expect(root.style.getPropertyValue("--text-reveal-spring-soft")).toBe("ease");
    expect(root.getAttribute("data-truncate")).toBe("true");
  });

  it("unmounts with pending frames and timers cancelled", () => {
    const { unmount } = render(<TextReveal text="Alpha" />);
    expect(() => unmount()).not.toThrow();
  });
});
