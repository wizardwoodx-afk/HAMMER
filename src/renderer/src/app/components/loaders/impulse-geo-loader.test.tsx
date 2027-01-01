import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { SiGeoLoader } from "./impulse-geo-loader";

describe("SiGeoLoader", () => {
  it("renders an accessible geometric status loader with default label and size", () => {
    render(<SiGeoLoader />);
    const status = screen.getByRole("status", { name: "Loading" });
    expect(status).toBeTruthy();
    expect(status.style.width).toBe("16px");
    expect(status.style.height).toBe("16px");
    const svg = status.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg?.querySelector(".si-geo-outer")).not.toBeNull();
    expect(svg?.querySelector(".si-geo-inner")).not.toBeNull();
    expect(svg?.querySelector(".si-geo-core")).not.toBeNull();
  });

  it("applies custom label, size, and tone", () => {
    render(<SiGeoLoader size={20} label="Running sub-agent" tone="foreground" />);
    const status = screen.getByRole("status", { name: "Running sub-agent" });
    expect(status.style.width).toBe("20px");
    expect(status.style.height).toBe("20px");
    expect(status.className).toContain("text-foreground");
  });
});
