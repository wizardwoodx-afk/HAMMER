import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { ApertureLoader, InlineActivity, OsLoader } from "./os-loader";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("the in-service loader set", () => {
  it("shows nothing for the first 350ms, then draws the beads", () => {
    vi.useFakeTimers();
    const { container } = render(<OsLoader label="Loading analytics" />);

    expect(container.querySelector("[data-component='bead-loader']")).toBeNull();
    advance(100);
    expect(container.querySelector("[data-component='bead-loader']")).toBeNull();
    advance(300);
    expect(container.querySelector("[data-component='bead-loader']")).toBeTruthy();
  });

  it("keeps the inline activity on the same spinner at a smaller size", () => {
    vi.useFakeTimers();
    const { container } = render(<InlineActivity label="Working" />);
    advance(400);
    const spinner = container.querySelector<HTMLElement>("[data-slot='radar-spinner-dots']")!;

    expect(spinner.style.getPropertyValue("--radar-spinner-width")).toBe("14px");
    expect(screen.getByText("Working…")).toBeTruthy();
  });

  it("hides the label visually when asked but keeps it announced", () => {
    vi.useFakeTimers();
    render(<OsLoader label="Loading analytics" showLabel={false} />);
    advance(400);
    expect(screen.getByText("Loading analytics…").className).toContain("sr-only");
  });

  it("carries role=status with the activity word as its accessible name", () => {
    vi.useFakeTimers();
    render(<InlineActivity label="Reading files" />);
    advance(400);

    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Reading files…");
    expect(status.querySelector("[data-slot='radar-spinner-dots']")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("never appears when the work resolves before the delay", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<OsLoader label="Loading analytics" />);
    advance(100);
    rerender(<OsLoader label="Loading analytics" loading={false} />);
    advance(1000);
    expect(container.querySelector("[role='status']")).toBeNull();
  });

  it("holds the minimum visible time once shown", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<OsLoader label="Loading analytics" />);
    advance(350);
    expect(container.querySelector("[role='status']")).toBeTruthy();

    rerender(<OsLoader label="Loading analytics" loading={false} />);
    advance(200);
    expect(container.querySelector("[role='status']")).toBeTruthy();

    advance(300);
    expect(container.querySelector("[role='status']")).toBeNull();
  });

  it("keeps ApertureLoader as the same component as OsLoader", () => {
    expect(ApertureLoader).toBe(OsLoader);
  });
});
