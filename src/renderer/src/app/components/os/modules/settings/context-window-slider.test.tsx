import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ContextWindowSlider } from "./context-window-slider";

/* Context cap law: three stops, one meaning. The marks are always
   200K / 400K / 1M, the value line shows the current cap, and the top stop
   clears the cap instead of storing a limit. */

afterEach(cleanup);

describe("context window slider", () => {
  it("prints the current cap, the reported window and the three marks", () => {
    render(
      <ContextWindowSlider
        label="Context window for Alpha"
        value={400_000}
        reported={1_000_000}
        onChange={() => {}}
      />,
    );
    expect(screen.getAllByText("400K").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("200K")).toBeTruthy();
    expect(screen.getByText("1M")).toBeTruthy();
    expect(screen.getByText("reports 1M")).toBeTruthy();
    expect(
      screen.getByRole("slider", { name: "Context window for Alpha" }).getAttribute(
        "aria-valuetext",
      ),
    ).toBe("400K tokens");
  });

  it("reads the top stop as no cap and clears the cap when moved there", () => {
    const onChange = vi.fn();
    render(
      <ContextWindowSlider
        label="Context window for Alpha"
        value={200_000}
        reported={0}
        onChange={onChange}
      />,
    );
    const input = screen.getByRole("slider", { name: "Context window for Alpha" });
    fireEvent.change(input, { target: { value: "2" } });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("moves down to a lower stop and shows it as the current value", () => {
    const onChange = vi.fn();
    render(
      <ContextWindowSlider
        label="Context window for Alpha"
        value={undefined}
        reported={1_000_000}
        onChange={onChange}
      />,
    );
    expect(screen.getByText("No cap")).toBeTruthy();
    const input = screen.getByRole("slider", { name: "Context window for Alpha" });
    expect(input.getAttribute("aria-valuetext")).toBe("No cap");
    fireEvent.change(input, { target: { value: "0" } });
    expect(onChange).toHaveBeenCalledWith(200_000);
  });
});
