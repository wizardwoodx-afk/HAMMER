/* SelfImpulse motion system. All rights reserved. */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { RingLoader } from "./ring-loader";

afterEach(cleanup);

describe("RingLoader", () => {
  it("draws a decorative track and progress arc at the requested size", () => {
    const { container } = render(<RingLoader size={24} />);
    const svg = container.querySelector("svg")!;

    expect(svg.getAttribute("width")).toBe("24");
    expect(svg.getAttribute("height")).toBe("24");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.querySelector("[data-slot='ring-loader-background']")).toBeTruthy();
    expect(svg.querySelector("[data-slot='ring-loader-progress']")?.getAttribute("stroke-dasharray")).toBe("33 67");
  });

  it("keeps an explicit aria-hidden override", () => {
    const { container } = render(<RingLoader aria-hidden={false} />);
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("false");
  });
});
