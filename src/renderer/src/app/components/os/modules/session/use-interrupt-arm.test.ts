import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { INTERRUPT_ARM_MS, useInterruptArm } from "./use-interrupt-arm";

/* The arm is a two-press promise: the first Escape only primes it, the
   second confirms, and the window closes by itself. */

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useInterruptArm", () => {
  it("arms on the first press and confirms once on the second", () => {
    const onConfirm = vi.fn();
    const { result } = renderHook(() => useInterruptArm(onConfirm));

    act(() => result.current.request());
    expect(result.current.armed).toBe(true);
    expect(onConfirm).not.toHaveBeenCalled();

    act(() => result.current.request());
    expect(result.current.armed).toBe(false);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("expires without confirming", () => {
    const onConfirm = vi.fn();
    const { result } = renderHook(() => useInterruptArm(onConfirm));

    act(() => result.current.request());
    act(() => {
      vi.advanceTimersByTime(INTERRUPT_ARM_MS);
    });
    expect(result.current.armed).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();

    /* a later press is a fresh first press, not a confirmation */
    act(() => result.current.request());
    expect(result.current.armed).toBe(true);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("reads the latest confirm callback without restarting the window", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { result, rerender } = renderHook(
      ({ cb }: { cb: () => void }) => useInterruptArm(cb),
      { initialProps: { cb: first } },
    );

    act(() => result.current.request());
    rerender({ cb: second });
    act(() => result.current.request());
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("can be disarmed explicitly", () => {
    const onConfirm = vi.fn();
    const { result } = renderHook(() => useInterruptArm(onConfirm));
    act(() => result.current.request());
    act(() => result.current.disarm());
    expect(result.current.armed).toBe(false);
    act(() => {
      vi.advanceTimersByTime(INTERRUPT_ARM_MS);
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("clears its timer on unmount", () => {
    const onConfirm = vi.fn();
    const { result, unmount } = renderHook(() => useInterruptArm(onConfirm));
    act(() => result.current.request());
    unmount();
    act(() => {
      vi.advanceTimersByTime(INTERRUPT_ARM_MS);
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
