import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  clampFps,
  resetSharedClock,
  sharedClockSubscribers,
  subscribeSharedClock,
  useSharedClock,
} from "./shared-clock";

let queue: FrameRequestCallback[];
let raf: ReturnType<typeof vi.spyOn>;
let cancel: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  queue = [];
  raf = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    queue.push(cb);
    return queue.length;
  });
  cancel = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  resetSharedClock();
  raf.mockRestore();
  cancel.mockRestore();
});

function runFrame(now: number): void {
  const next = queue.shift();
  expect(next).toBeDefined();
  act(() => next!(now));
}

function Probe({ enabled = true }: { enabled?: boolean }) {
  const frame = useSharedClock(30, enabled);
  return <span data-testid="frame">{frame}</span>;
}

describe("clampFps", () => {
  it("keeps whole rates inside 1..120 and falls back for non-finite input", () => {
    expect(clampFps(30)).toBe(30);
    expect(clampFps(12.6)).toBe(13);
    expect(clampFps(0)).toBe(1);
    expect(clampFps(1000)).toBe(120);
    expect(clampFps(Number.NaN)).toBe(24);
    expect(clampFps(Number.POSITIVE_INFINITY, 12)).toBe(12);
  });
});

describe("subscribeSharedClock", () => {
  it("runs one loop for every listener at the same rate", () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = subscribeSharedClock(30, a);
    const offB = subscribeSharedClock(30, b);

    expect(raf).toHaveBeenCalledTimes(1);
    expect(sharedClockSubscribers(30)).toBe(2);

    runFrame(1000);
    expect(a).toHaveBeenCalledWith(1);
    expect(b).toHaveBeenCalledWith(1);

    /* under one frame interval nothing advances */
    runFrame(1010);
    expect(a).toHaveBeenCalledTimes(1);

    runFrame(1040);
    expect(a).toHaveBeenCalledTimes(2);

    offA();
    expect(sharedClockSubscribers(30)).toBe(1);
    offB();
    expect(sharedClockSubscribers(30)).toBe(0);
    expect(cancel).toHaveBeenCalled();
  });

  it("keeps different frame rates on separate loops", () => {
    const offA = subscribeSharedClock(30, vi.fn());
    const offB = subscribeSharedClock(12, vi.fn());
    expect(raf).toHaveBeenCalledTimes(2);
    offA();
    offB();
  });

  it("stops the loop when the last listener leaves inside a frame", () => {
    let off: () => void = () => {};
    const listener = vi.fn(() => off());
    off = subscribeSharedClock(24, listener);
    runFrame(1000);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(sharedClockSubscribers(24)).toBe(0);
    expect(cancel).toHaveBeenCalled();
  });

  it("resets the frame count after the loop empties", () => {
    const seen: number[] = [];
    const off = subscribeSharedClock(30, (frame) => seen.push(frame));
    runFrame(1000);
    runFrame(1040);
    off();
    /* the mocked cancel cannot unschedule the pending callback; drop it the
       way the browser would on cancelAnimationFrame */
    queue.length = 0;
    const offAgain = subscribeSharedClock(30, (frame) => seen.push(frame));
    runFrame(2000);
    expect(seen).toEqual([1, 2, 1]);
    offAgain();
  });
});

describe("useSharedClock", () => {
  it("feeds a component from the shared loop and stays still when disabled", () => {
    const { rerender } = render(<Probe enabled={false} />);
    expect(raf).not.toHaveBeenCalled();
    expect(screen.getByTestId("frame").textContent).toBe("0");

    rerender(<Probe />);
    expect(raf).toHaveBeenCalledTimes(1);
    runFrame(1000);
    expect(screen.getByTestId("frame").textContent).toBe("1");
  });
});
