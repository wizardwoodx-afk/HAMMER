/* SelfImpulse motion system. All rights reserved. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { observeReducedMotion, prefersReducedMotion } from "./reduced-motion";

afterEach(() => {
  delete document.documentElement.dataset.motionMode;
  vi.unstubAllGlobals();
});

describe("prefersReducedMotion", () => {
  it("lets the app's Motion setting win over the OS query", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    document.documentElement.dataset.motionMode = "full";
    expect(prefersReducedMotion()).toBe(false);

    document.documentElement.dataset.motionMode = "reduced";
    expect(prefersReducedMotion()).toBe(true);
  });

  it("falls back to the OS query when no setting is painted", () => {
    const matchMedia = vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal("matchMedia", matchMedia);
    expect(prefersReducedMotion()).toBe(true);
    expect(matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
  });

  it("is false when neither source exists", () => {
    expect(prefersReducedMotion()).toBe(false);
  });
});

describe("observeReducedMotion", () => {
  it("notifies on an attribute change and stops after unsubscribe", async () => {
    const listener = vi.fn();
    const unsubscribe = observeReducedMotion(listener);

    document.documentElement.dataset.motionMode = "reduced";
    await Promise.resolve();
    expect(listener).toHaveBeenCalled();

    unsubscribe();
    listener.mockClear();
    document.documentElement.dataset.motionMode = "full";
    await Promise.resolve();
    expect(listener).not.toHaveBeenCalled();
  });

  it("shares one attribute observer between listeners", async () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = observeReducedMotion(a);
    const offB = observeReducedMotion(b);

    document.documentElement.dataset.motionMode = "reduced";
    await Promise.resolve();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);

    offA();
    offB();
  });
});
