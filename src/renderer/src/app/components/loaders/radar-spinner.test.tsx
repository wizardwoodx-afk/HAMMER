/* SelfImpulse motion system. All rights reserved. */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { RadarSpinner } from "./radar-spinner";

afterEach(cleanup);

describe("RadarSpinner", () => {
  it("paints one decorative element sized through its variables", () => {
    const { container } = render(<RadarSpinner size={20} />);
    const el = container.firstElementChild as HTMLElement;

    expect(container.querySelectorAll("[data-slot='radar-spinner-dots']")).toHaveLength(1);
    expect(el.getAttribute("aria-hidden")).toBe("true");
    expect(el.style.getPropertyValue("--radar-spinner-width")).toBe("20px");
    expect(el.style.getPropertyValue("--radar-spinner-height")).toBe("20px");
  });

  it("announces itself only when it stands alone", () => {
    render(<RadarSpinner label="Working" />);
    expect(screen.getByRole("img", { name: "Working" })).toBeTruthy();
  });

  it("ships the baked frame strip, the grid and the reduced-motion tier", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/renderer/src/app/components/loaders/radar-spinner.css"),
      "utf8",
    );

    expect(css).toContain("--radar-frames: url(\"data:image/png;base64,");
    expect(css).toContain("--radar-grid: url(\"data:image/svg+xml,");
    expect(css).toContain("html[data-motion-mode='reduced'] [data-slot=\"radar-spinner-dots\"]::before");
    expect(css).toContain("radar-spinner-essential 3.6s linear infinite");
  });
});
