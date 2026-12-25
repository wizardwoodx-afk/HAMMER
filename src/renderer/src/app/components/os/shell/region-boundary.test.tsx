import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RegionErrorBoundary } from "./region-boundary";

function Boom(): React.JSX.Element {
  throw new Error("kaboom");
}

afterEach(cleanup);

describe("RegionErrorBoundary", () => {
  it("renders its children while healthy", () => {
    render(
      <RegionErrorBoundary region="sidebar">
        <p>alive</p>
      </RegionErrorBoundary>,
    );
    expect(screen.getByText("alive")).toBeTruthy();
  });

  it("keeps a render failure local and offers a retry", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(
      <div>
        <p>outside survives</p>
        <RegionErrorBoundary region="sidebar">
          <Boom />
        </RegionErrorBoundary>
      </div>,
    );
    expect(screen.getByText("outside survives")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("sidebar");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    spy.mockRestore();
  });

  it("retries by re-rendering the region", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let shouldThrow = true;
    function Flaky(): React.JSX.Element {
      if (shouldThrow) throw new Error("first try");
      return <p>recovered</p>;
    }
    render(
      <RegionErrorBoundary region="workspace">
        <Flaky />
      </RegionErrorBoundary>,
    );
    shouldThrow = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("recovered")).toBeTruthy();
    spy.mockRestore();
  });

  it("renders nothing on failure in silent mode (overlays)", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { container } = render(
      <RegionErrorBoundary region="tour" silent>
        <Boom />
      </RegionErrorBoundary>,
    );
    expect(container.innerHTML).toBe("");
    spy.mockRestore();
  });
});
