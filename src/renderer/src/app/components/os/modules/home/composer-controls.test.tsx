import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { OsModel } from "@/lib/types/selfimpulse";
import {
  isFavorite,
  modelPrefKey,
  readModelPreferences,
  setModelEffort,
  setModelThinking,
  toggleFavorite,
} from "@/lib/model-preferences";
import { EffortPill, ModesMenu } from "./composer-controls";

/* The effort pill is the third composer key: it wears the current rung, opens
   the six-row vocabulary, writes the one preference store, and disappears
   when the model has nothing to tune. */

const KEY = modelPrefKey("acme", "Alpha");

function model(over: Partial<OsModel> = {}): OsModel {
  return {
    id: "acme:Alpha",
    name: "Alpha",
    providerId: "acme",
    contextWindow: 0,
    maxOutputTokens: 0,
    pricing: { input: 0, output: 0 },
    speedTokensPerSec: 0,
    capabilities: ["reasoning"],
    tier: "balanced",
    releasedAt: new Date(0).toISOString(),
    ...over,
  };
}

beforeEach(() => {
  setModelEffort(KEY, null);
  setModelThinking(KEY, true);
  if (isFavorite(readModelPreferences(), KEY)) toggleFavorite(KEY);
});

afterEach(() => {
  cleanup();
  setModelEffort(KEY, null);
  setModelThinking(KEY, true);
  if (isFavorite(readModelPreferences(), KEY)) toggleFavorite(KEY);
});

describe("effort pill", () => {
  it("wears the current rung for a reasoning model", () => {
    render(<EffortPill model={model()} />);
    expect(screen.getByRole("button", { name: /Thinking effort: Default/ })).toBeTruthy();
  });

  it("writes the chosen rung to the shared preference store", async () => {
    const user = userEvent.setup();
    render(<EffortPill model={model()} />);
    await user.click(screen.getByRole("button", { name: /Thinking effort: Default/ }));
    await user.click(screen.getByRole("menuitemradio", { name: /Max/ }));
    expect(readModelPreferences().effort[KEY]).toBe("max");
    expect(screen.getByRole("button", { name: /Thinking effort: Max/ })).toBeTruthy();
  });

  it("offers every rung and wears the XHigh one when chosen", async () => {
    const user = userEvent.setup();
    render(<EffortPill model={model()} />);
    await user.click(screen.getByRole("button", { name: /Thinking effort: Default/ }));
    for (const label of ["Default", "Low", "Medium", "High", "XHigh", "Max"]) {
      expect(screen.getByRole("menuitemradio", { name: new RegExp(`^${label}`) })).toBeTruthy();
    }
    await user.click(screen.getByRole("menuitemradio", { name: /XHigh/ }));
    expect(readModelPreferences().effort[KEY]).toBe("xhigh");
    expect(screen.getByRole("button", { name: /Thinking effort: XHigh/ })).toBeTruthy();
  });

  it("stays out of the rail when the model does not reason", () => {
    const { container } = render(<EffortPill model={model({ capabilities: [] })} />);
    expect(container.firstChild).toBeNull();
  });

  it("stays out of the rail while thinking is switched off", () => {
    setModelThinking(KEY, false);
    const { container } = render(<EffortPill model={model()} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders nothing without a model", () => {
    const { container } = render(<EffortPill model={undefined} />);
    expect(container.firstChild).toBeNull();
  });
});

describe("modes menu goal gating", () => {
  it("offers Goal when the engine allows hands-off runs", async () => {
    const user = userEvent.setup();
    render(<ModesMenu onInsertText={() => undefined} goalAllowed />);
    await user.click(screen.getByRole("button", { name: "Add files, tools and more" }));
    expect(screen.getByRole("menuitem", { name: "Goal" })).toBeTruthy();
  });

  it("hides Goal in Home where hands-off runs are refused", async () => {
    const user = userEvent.setup();
    render(<ModesMenu onInsertText={() => undefined} goalAllowed={false} />);
    await user.click(screen.getByRole("button", { name: "Add files, tools and more" }));
    expect(screen.queryByRole("menuitem", { name: "Goal" })).toBeNull();
  });
});
