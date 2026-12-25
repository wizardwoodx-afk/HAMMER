import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ContextMeter, contextLevel } from "./context-meter";

/* The meter is a claim about a number: with no reading it must say so, and
   with one it must show exactly the used/capacity pair it was given - plus a
   cache share only when a real source reported one. */

afterEach(cleanup);

describe("context meter", () => {
  it("says No reading yet (and why) when there is no reading", () => {
    render(<ContextMeter unknownReason="No task is running in this session yet." />);
    expect(screen.getByText("No reading yet")).toBeTruthy();
    expect(screen.getByText(": No task is running in this session yet.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("treats a missing capacity as unknown, never as a zero window", () => {
    render(<ContextMeter used={12_400} capacity={0} />);
    expect(screen.getByText("No reading yet")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("speaks the honest reading in the trigger's name", () => {
    render(<ContextMeter used={12_400} capacity={200_000} />);
    const trigger = screen.getByRole("button", {
      name: "Context: 12.4k of 200k tokens used, 6%",
    });
    expect(trigger).toBeTruthy();
    expect(trigger.textContent).toContain("6%");
  });

  it("derives the percent from used/capacity when the source omits one", () => {
    render(<ContextMeter used={184_000} capacity={200_000} />);
    expect(
      screen.getByRole("button", { name: /tokens used, 92%/ }),
    ).toBeTruthy();
  });

  it("keeps the source's percent when it is given (it may exceed 100)", () => {
    render(<ContextMeter used={210_000} capacity={200_000} percent={105} />);
    expect(
      screen.getByRole("button", { name: /tokens used, 105%/ }),
    ).toBeTruthy();
  });

  it("counts a zero reading as a real reading, not as unknown", () => {
    render(<ContextMeter used={0} capacity={200_000} />);
    expect(screen.queryByText("No reading yet")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Context: 0 of 200k tokens used, 0%" }),
    ).toBeTruthy();
  });

  it("draws the bar with a transform, never an animated width", () => {
    const { container } = render(<ContextMeter used={50_000} capacity={200_000} />);
    const bar = container.querySelector<HTMLElement>("span[style]");
    expect(bar?.style.transform).toBe("scaleX(0.25)");
    expect(bar?.style.width).toBe("");
  });

  it("opens the real numbers, the remainder, cache share and contributors", () => {
    render(
      <ContextMeter
        used={12_400}
        capacity={200_000}
        cacheHitPercent={41}
        categories={[
          { id: "messages", label: "Messages", tokens: 9_000 },
          { id: "tools", label: "Tool catalog", tokens: 3_400, percent: 27 },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Context:/ }));

    expect(screen.getByLabelText("Context details")).toBeTruthy();
    expect(screen.getByText("12.4k")).toBeTruthy();
    expect(screen.getByText("200k")).toBeTruthy();
    expect(screen.getByText("188k")).toBeTruthy();
    expect(screen.getByText("41%")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Context contributors" })).toBeTruthy();
    expect(screen.getByText("Messages")).toBeTruthy();
    expect(screen.getByText("9k · 73%")).toBeTruthy();
    expect(screen.getByText("Tool catalog")).toBeTruthy();
    expect(screen.getByText("3.4k · 27%")).toBeTruthy();
  });

  it("omits the cache row when no real cache figure exists", () => {
    render(<ContextMeter used={12_400} capacity={200_000} />);
    fireEvent.click(screen.getByRole("button", { name: /Context:/ }));
    expect(screen.queryByText("Cache hit")).toBeNull();
  });

  it("closes on Escape and returns to the trigger", () => {
    render(<ContextMeter used={12_400} capacity={200_000} />);
    const trigger = screen.getByRole("button", { name: /Context:/ });
    fireEvent.click(trigger);
    expect(screen.getByLabelText("Context details")).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText("Context details"), { key: "Escape" });
    expect(screen.queryByLabelText("Context details")).toBeNull();
  });
});

describe("contextLevel", () => {
  it("is calm below 85, high at 85 and critical at 100", () => {
    expect(contextLevel(0)).toBe("calm");
    expect(contextLevel(84)).toBe("calm");
    expect(contextLevel(85)).toBe("high");
    expect(contextLevel(99)).toBe("high");
    expect(contextLevel(100)).toBe("critical");
    expect(contextLevel(150)).toBe("critical");
    expect(contextLevel(Number.NaN)).toBe("calm");
  });
});
