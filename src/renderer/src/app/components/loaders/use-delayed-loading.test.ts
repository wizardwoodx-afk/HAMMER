import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LOADER_DELAY_MS,
  LOADER_MIN_VISIBLE_MS,
  useDelayedLoading,
} from "./use-delayed-loading";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderLoading(initial = true) {
  return renderHook(
    ({ loading }: { loading: boolean }) => useDelayedLoading(loading),
    { initialProps: { loading: initial } },
  );
}

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("useDelayedLoading", () => {
  it("shows nothing for a fast response", () => {
    vi.useFakeTimers();
    const { result } = renderLoading();

    advance(100);
    expect(result.current).toBe(false);
  });

  it("appears once the delay has passed", () => {
    vi.useFakeTimers();
    const { result } = renderLoading();

    advance(LOADER_DELAY_MS - 1);
    expect(result.current).toBe(false);
    advance(1);
    expect(result.current).toBe(true);
  });

  it("never appears when the work resolves before the delay", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderLoading();

    advance(100);
    rerender({ loading: false });
    advance(1000);
    expect(result.current).toBe(false);
  });

  it("holds for the minimum visible time after the work resolves", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderLoading();

    advance(LOADER_DELAY_MS); // shown at 350
    expect(result.current).toBe(true);

    rerender({ loading: false }); // resolved at 350
    advance(200);
    expect(result.current).toBe(true); // 200ms after resolve: still held

    advance(LOADER_MIN_VISIBLE_MS - 200); // hold elapsed
    expect(result.current).toBe(false);
  });

  it("disappears immediately when the work outlives the hold", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderLoading();

    advance(LOADER_DELAY_MS); // shown
    advance(LOADER_MIN_VISIBLE_MS); // hold satisfied
    rerender({ loading: false });
    expect(result.current).toBe(false);
  });

  it("re-delays the next appearance after hiding", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderLoading();

    advance(LOADER_DELAY_MS);
    advance(LOADER_MIN_VISIBLE_MS);
    rerender({ loading: false });
    expect(result.current).toBe(false);

    rerender({ loading: true });
    advance(100);
    expect(result.current).toBe(false); // the delay starts over
    advance(LOADER_DELAY_MS - 100);
    expect(result.current).toBe(true);
  });

  it("honours custom delay and hold windows", () => {
    vi.useFakeTimers();
    const { result } = renderHook(
      ({ loading }: { loading: boolean }) =>
        useDelayedLoading(loading, { delayMs: 120, minVisibleMs: 80 }),
      { initialProps: { loading: true } },
    );

    advance(119);
    expect(result.current).toBe(false);
    advance(1);
    expect(result.current).toBe(true);
  });

  it("clears its timers on unmount", () => {
    vi.useFakeTimers();
    const { unmount } = renderLoading();
    unmount();
    expect(() => advance(1000)).not.toThrow();
  });
});
