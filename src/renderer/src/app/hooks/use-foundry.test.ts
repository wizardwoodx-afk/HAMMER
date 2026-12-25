import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useMediaQuery } from "./use-foundry";

const originalMatchMedia = window.matchMedia;

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
});

function stubMatchMedia(matches: boolean) {
  const listeners = new Set<() => void>();
  const mql = {
    matches,
    media: "",
    addEventListener: vi.fn((_: string, fn: () => void) => listeners.add(fn)),
    removeEventListener: vi.fn((_: string, fn: () => void) => listeners.delete(fn)),
  };
  window.matchMedia = vi.fn(() => mql) as unknown as typeof window.matchMedia;
  return { mql, listeners };
}

describe("useMediaQuery", () => {
  it("seeds its state from matchMedia on the very first render", () => {
    stubMatchMedia(true);
    const { result } = renderHook(() => useMediaQuery("(max-width: 767px)"));
    /* no effect has run yet on the first result: the initializer answered */
    expect(result.current).toBe(true);
  });

  it("follows change events from the media query list", () => {
    const { mql, listeners } = stubMatchMedia(false);
    const { result } = renderHook(() => useMediaQuery("(max-width: 767px)"));
    expect(result.current).toBe(false);
    mql.matches = true;
    act(() => {
      for (const notify of listeners) notify();
    });
    expect(result.current).toBe(true);
  });

  it("stays false where matchMedia does not exist", () => {
    // @ts-expect-error - deliberately removing the API for the guard path
    delete window.matchMedia;
    const { result } = renderHook(() => useMediaQuery("(max-width: 767px)"));
    expect(result.current).toBe(false);
  });
});
