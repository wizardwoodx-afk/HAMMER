import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  HOVER_FLYOUT_CLOSE_MS,
  HOVER_FLYOUT_OPEN_MS,
  HoverFlyout,
} from "./hover-flyout";

function renderFlyout(disabled = false) {
  return render(
    <HoverFlyout label="Effort" disabled={disabled} trigger={<span>Effort</span>}>
      <button type="button" role="menuitem">
        Low
      </button>
      <button type="button" role="menuitem">
        High
      </button>
    </HoverFlyout>,
  );
}

const trigger = () => screen.getByRole("button", { name: "Effort" });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("HoverFlyout", () => {
  it("opens 120ms after hover, not before", () => {
    renderFlyout();
    fireEvent.pointerOver(trigger());
    expect(screen.queryByRole("menu")).toBeNull();
    act(() => vi.advanceTimersByTime(HOVER_FLYOUT_OPEN_MS - 1));
    expect(screen.queryByRole("menu")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("closes 180ms after leaving, and the bridge to the menu keeps it open", () => {
    renderFlyout();
    fireEvent.pointerOver(trigger());
    act(() => vi.advanceTimersByTime(HOVER_FLYOUT_OPEN_MS));
    fireEvent.pointerOut(trigger());
    act(() => vi.advanceTimersByTime(HOVER_FLYOUT_CLOSE_MS - 1));
    expect(screen.getByRole("menu")).toBeTruthy();
    // the pointer is now over the flyout (crossing the gap): the close cancels
    fireEvent.pointerOver(screen.getByRole("menu"));
    act(() => vi.advanceTimersByTime(HOVER_FLYOUT_CLOSE_MS * 3));
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.pointerOut(screen.getByRole("menu"));
    act(() => vi.advanceTimersByTime(HOVER_FLYOUT_CLOSE_MS));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("toggles on click (touch and keyboard reach it too)", () => {
    renderFlyout();
    fireEvent.click(trigger());
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.click(trigger());
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens with ArrowLeft on the keyboard and focuses the first item", () => {
    renderFlyout();
    fireEvent.keyDown(trigger(), { key: "ArrowLeft" });
    const items = screen.getAllByRole("menuitem");
    expect(document.activeElement).toBe(items[0]);
  });

  it("closes on Escape and returns focus to the row", () => {
    renderFlyout();
    fireEvent.click(trigger());
    const item = screen.getAllByRole("menuitem")[1] as HTMLElement;
    item.focus();
    fireEvent.keyDown(item, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it("never opens while disabled", () => {
    renderFlyout(true);
    fireEvent.pointerOver(trigger());
    act(() => vi.advanceTimersByTime(HOVER_FLYOUT_OPEN_MS * 2));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(trigger());
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
