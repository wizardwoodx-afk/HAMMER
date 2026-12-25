/* SelfImpulse motion system. All rights reserved. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { flushPending, pinSpinPhase, resetSpinPhase, schedulePin, useSpinPhase } from "./spin-phase";

let queue: FrameRequestCallback[];

beforeEach(() => {
  queue = [];
  vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    queue.push(cb);

    return queue.length;
  });
  vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  resetSpinPhase();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function connected(): HTMLSpanElement {
  const el = document.createElement("span");
  document.body.append(el);

  return el;
}

describe("pinSpinPhase", () => {
  it("pins only running infinite loops to the timeline origin without touching already-pinned or paused ones", () => {
    let timingCalls = 0;

    const animation = (iterations: number, startTime: number, playState?: AnimationPlayState) => ({
      startTime,
      playState,
      effect: {
        getTiming: () => {
          timingCalls++;

          return { iterations } as EffectTiming;
        },
      },
    });

    const loops = [animation(Infinity, 1234, "running"), animation(Infinity, 87, "running")];
    const alreadyPinned = animation(Infinity, 0, "running");
    const paused = animation(Infinity, 500, "paused");
    const fade = animation(1, 1234, "running");

    pinSpinPhase({ getAnimations: () => [...loops, alreadyPinned, paused, fade] });

    expect(loops.map((loop) => loop.startTime)).toEqual([0, 0]);
    expect(alreadyPinned.startTime).toBe(0);
    expect(paused.startTime).toBe(500);
    expect(fade.startTime).toBe(1234);
    // Already-pinned and paused animations short-circuit before calling getTiming().
    expect(timingCalls).toBe(3);
  });

  it("is a no-op where the element cannot report animations", () => {
    expect(() => pinSpinPhase({})).not.toThrow();
  });
});

describe("schedulePin", () => {
  it("coalesces many elements into one frame", () => {
    const a = connected();
    const b = connected();
    schedulePin(a);
    schedulePin(b);
    expect(queue).toHaveLength(1);
    flushPending();
    expect(queue).toHaveLength(1);
  });

  it("skips elements marked offscreen, and drops disconnected ones when the frame runs", () => {
    const hidden = connected();
    hidden.setAttribute("data-offscreen", "");
    schedulePin(hidden);
    expect(queue).toHaveLength(0);

    const gone = connected();
    const getAnimations = vi.fn(() => []);
    gone.getAnimations = getAnimations as unknown as Element["getAnimations"];
    schedulePin(gone);
    gone.remove();
    flushPending();
    expect(getAnimations).not.toHaveBeenCalled();
  });
});

describe("useSpinPhase", () => {
  it("attaches on ref and detaches on unmount without throwing", () => {
    function Probe() {
      const ref = useSpinPhase<HTMLSpanElement>();

      return <span ref={ref} data-testid="spin" />;
    }

    const { getByTestId, unmount } = render(<Probe />);
    expect(getByTestId("spin")).toBeTruthy();
    expect(() => unmount()).not.toThrow();
  });
});
