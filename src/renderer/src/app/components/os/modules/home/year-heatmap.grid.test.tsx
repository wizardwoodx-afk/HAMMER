import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useOsBoot } from "../../../../lib/stores/os-boot-store";
import type { BootData } from "../../../../lib/stores/os-boot-store";
import { YearHeatmap } from "./year-heatmap";
import { localDayKey } from "./year-heatmap-model";

/* ============================================================================
   The Activity calendar is ONE tab stop: a real ARIA grid with weekday rows,
   roving tabindex (arrows walk days, Home/End take the row ends), and a named
   gridcell per day. It used to be up to 364 tab stops on bare spans.
   ========================================================================= */

const TODAY = new Date();

function bootWith(overrides: Partial<BootData>): BootData {
  return { ...useOsBoot.getState().data, ...overrides };
}

/** The local day key n days back, via the same calendar math the grid uses. */
function daysAgo(n: number): string {
  return localDayKey(new Date(TODAY.getFullYear(), TODAY.getMonth(), TODAY.getDate() - n));
}

function tabbableCells(): HTMLElement[] {
  return screen
    .getAllByRole("gridcell")
    .filter((cell) => cell.getAttribute("tabindex") === "0");
}

function focusedDayKey(): string | null {
  return document.activeElement?.getAttribute("data-day-key") ?? null;
}

function press(key: string): void {
  const active = document.activeElement;
  const target =
    active instanceof HTMLElement && active.getAttribute("data-day-key")
      ? active
      : screen.getByRole("grid");
  fireEvent.keyDown(target, { key });
}

beforeEach(() => {
  useOsBoot.setState({ data: bootWith({ sessions: [], usageSeries: null }) });
});

afterEach(() => cleanup());

describe("YearHeatmap grid", () => {
  it("is one tab stop: a grid of seven weekday rows with exactly one tabbable day", () => {
    render(createElement(YearHeatmap));
    expect(screen.getByRole("grid")).toBeTruthy();
    expect(screen.getAllByRole("row")).toHaveLength(7);
    expect(screen.getAllByRole("gridcell").length).toBeGreaterThan(300);
    expect(tabbableCells()).toHaveLength(1);
    /* today starts active */
    expect(tabbableCells()[0]?.getAttribute("aria-current")).toBe("date");
  });

  it("names every day with its date and count", () => {
    render(createElement(YearHeatmap));
    for (const cell of screen.getAllByRole("gridcell")) {
      expect(cell.getAttribute("aria-label")).toMatch(
        /^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} · \d+ sessions?$/,
      );
    }
  });

  it("walks days with the arrows, keeping a single roving tab stop", () => {
    render(createElement(YearHeatmap));
    const today = daysAgo(0);
    expect(tabbableCells()[0]?.getAttribute("data-day-key")).toBe(today);

    press("ArrowLeft");
    expect(focusedDayKey()).toBe(daysAgo(7));
    expect(tabbableCells()).toHaveLength(1);
    expect(tabbableCells()[0]?.getAttribute("data-day-key")).toBe(daysAgo(7));

    press("ArrowRight");
    expect(focusedDayKey()).toBe(today);

    /* up/down walk the weekday axis; future days are skipped, so the pair
       always lands back on today */
    press("ArrowUp");
    press("ArrowDown");
    expect(focusedDayKey()).toBe(today);
  });

  it("takes the row ends with Home and End", () => {
    render(createElement(YearHeatmap));
    press("Home");
    expect(focusedDayKey()).toBe(daysAgo(51 * 7));
    press("End");
    expect(focusedDayKey()).toBe(daysAgo(0));
  });

  it("has nothing to activate: Enter and Space leave the day in place", () => {
    render(createElement(YearHeatmap));
    press("ArrowLeft");
    const active = focusedDayKey();
    press("Enter");
    expect(focusedDayKey()).toBe(active);
    press(" ");
    expect(focusedDayKey()).toBe(active);
  });

  it("adopts a day that receives focus directly (click or programmatic)", () => {
    render(createElement(YearHeatmap));
    const cell = screen
      .getAllByRole("gridcell")
      .find((c) => c.getAttribute("data-day-key") === daysAgo(30));
    expect(cell).toBeTruthy();
    act(() => cell!.focus());
    expect(tabbableCells()).toHaveLength(1);
    expect(tabbableCells()[0]).toBe(cell);
  });
});
