import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWindowStore, type WindowSpec } from "./window-store";

/* A resize drag commits geometry every animation frame. Each commit used to
   serialize the whole layout and hit localStorage synchronously; the store
   now coalesces those writes on a trailing edge while the React state stays
   immediate. */

const KEY = "selfimpulse.windows.v1";

function spec(): WindowSpec {
  return {
    id: "win-1",
    moduleId: "home",
    title: "Home",
    x: 8,
    y: 8,
    w: 500,
    h: 400,
    z: 1,
    kind: "normal",
  };
}

describe("window geometry persistence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    useWindowStore.setState({
      windows: [spec()],
      windowsMode: true,
      topZ: 1,
      seq: 1,
    });
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("coalesces per-frame resize writes into one trailing write", () => {
    const spy = vi.spyOn(localStorage, "setItem");
    const writes = () =>
      spy.mock.calls.filter(([key]) => key === KEY).length;

    const { resizeWindow } = useWindowStore.getState();
    resizeWindow("win-1", 600, 500);
    resizeWindow("win-1", 640, 520);
    resizeWindow("win-1", 700, 560);

    /* the state is already final; storage has not been touched mid-drag */
    expect(useWindowStore.getState().windows[0]).toMatchObject({ w: 700, h: 560 });
    expect(writes()).toBe(0);

    vi.advanceTimersByTime(150);
    expect(writes()).toBe(1);
    const raw = spy.mock.calls.find(([key]) => key === KEY)![1] as string;
    expect(JSON.parse(raw).windows[0]).toMatchObject({ w: 700, h: 560 });
  });

  it("a deliberate action flushes the pending write before its own", () => {
    const spy = vi.spyOn(localStorage, "setItem");
    useWindowStore.getState().resizeWindow("win-1", 610, 410);
    useWindowStore.getState().openWindow("apps", { w: 1000, h: 800 });

    const written = spy.mock.calls
      .filter(([key]) => key === KEY)
      .map(([, raw]) => JSON.parse(raw as string).windows[0] as WindowSpec);
    expect(written.at(-1)).toMatchObject({ w: 610, h: 410 });
  });
});
