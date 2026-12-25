import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useActiveSeries } from "./chart-legend";

/* The legend's mute state must follow the series it is given: charts re-render
   with new ids as data arrives, and a series the operator never muted has to
   stay visible across that change. */

describe("useActiveSeries", () => {
  it("starts every given id active", () => {
    const { result } = renderHook(() => useActiveSeries(["a", "b"]));
    expect([...result.current.active]).toEqual(["a", "b"]);
  });

  it("toggles one id off and on", () => {
    const { result } = renderHook(() => useActiveSeries(["a", "b"]));
    act(() => result.current.toggle("a"));
    expect(result.current.active.has("a")).toBe(false);
    expect(result.current.active.has("b")).toBe(true);
    act(() => result.current.toggle("a"));
    expect(result.current.active.has("a")).toBe(true);
  });

  it("keeps ids that arrive later active instead of hiding them", () => {
    const { result, rerender } = renderHook(({ ids }) => useActiveSeries(ids), {
      initialProps: { ids: ["a"] as string[] },
    });
    act(() => result.current.toggle("a"));
    expect(result.current.active.has("a")).toBe(false);

    rerender({ ids: ["a", "b"] });
    /* the new series is visible… */
    expect(result.current.active.has("b")).toBe(true);
    /* …and the operator's mute on the old one survives */
    expect(result.current.active.has("a")).toBe(false);
  });

  it("drops ids that leave the list", () => {
    const { result, rerender } = renderHook(({ ids }) => useActiveSeries(ids), {
      initialProps: { ids: ["a", "b"] as string[] },
    });
    rerender({ ids: ["b"] });
    expect([...result.current.active]).toEqual(["b"]);
  });
});
