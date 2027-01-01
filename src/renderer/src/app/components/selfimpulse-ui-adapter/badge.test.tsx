import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SiBadge, type SiBadgeTone } from "./badge";

afterEach(cleanup);

describe("SiBadge", () => {
  it("renders the selfimpulse-ui badge inside the selfimpulse-ui scope", () => {
    render(<SiBadge>3 agents</SiBadge>);
    const badge = screen.getByTestId("badge");
    expect(badge.textContent).toBe("3 agents");
    expect(badge.closest(".si-ui-scope")).not.toBeNull();
  });

  it("maps the app tone vocabulary onto selfimpulse-ui variants", () => {
    render(<SiBadge tone="success">ready</SiBadge>);
    expect(screen.getByTestId("badge").getAttribute("data-variant")).toBe("success");
  });

  it("falls back to neutral for a tone the catalog does not know", () => {
    render(<SiBadge tone={"mystery" as SiBadgeTone}>x</SiBadge>);
    expect(screen.getByTestId("badge").getAttribute("data-variant")).toBe("neutral");
  });

  it("renders the dot as decoration so the text stays the accessible name", () => {
    render(<SiBadge tone="accent" dot>live</SiBadge>);
    const dot = screen.getByTestId("badge-dot");
    expect(dot.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByTestId("badge").textContent).toBe("live");
  });

  it("formats a numeric count with the max cap", () => {
    render(<SiBadge count={1200} max={99} />);
    expect(screen.getByTestId("badge").textContent).toBe("1k+");
  });

  it("passes the size through to the catalog", () => {
    render(<SiBadge size="sm">1</SiBadge>);
    expect(screen.getByTestId("badge").className).toContain("h-[18px]");
  });
});
