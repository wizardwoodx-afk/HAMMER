import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JumpToLatest, liveStripPill } from "./live-strip";
import { THREAD_PIN_SLACK_PX, useThreadPin } from "./use-thread-pin";

/* The thread's pin: while the reader sits at the live edge new content keeps
   following; scrolling up releases it and shows the jump affordance; jumping
   back re-arms the follow until the reader scrolls up again. A size change
   that carries no new turn (a late layout, a pane resize) must not push the
   pinned reader off the bottom edge either. */

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Harness({ content }: { content: string }) {
  const pin = useThreadPin(content);
  const strip = liveStripPill(pin.pinned, true);
  return (
    <div>
      <div
        data-testid="thread"
        ref={pin.scrollRef}
        onScroll={pin.handleScroll}
        style={{ overflowY: "auto", height: 300 }}
      >
        <div style={{ height: 1000 }}>{content}</div>
      </div>
      {strip === "jump" && <JumpToLatest onClick={pin.scrollToLatest} />}
      {strip === "status" && <div data-testid="status-island">Working</div>}
    </div>
  );
}

/* happy-dom has no layout: the box metrics are faked, but they stay MUTABLE so
   a test can simulate height changes that a real browser finds on its own
   (late fonts, an image landing, a fold opening, the pane resizing). */
function fakeScrollBox(el: HTMLElement, initialHeight: number, initialClientHeight = 300) {
  let scrollHeight = initialHeight;
  let clientHeight = initialClientHeight;
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    get: () => scrollHeight,
  });
  Object.defineProperty(el, "clientHeight", {
    configurable: true,
    get: () => clientHeight,
  });
  return {
    grow: (by = 400) => {
      scrollHeight += by;
    },
    setClientHeight: (next: number) => {
      clientHeight = next;
    },
  };
}

/* The hook watches sizes through ResizeObserver; happy-dom cannot lay out, so
   the test owns the trigger and fires it when it wants a size change. */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  callback: ResizeObserverCallback;
  targets = new Set<Element>();
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
    FakeResizeObserver.instances = FakeResizeObserver.instances.filter((i) => i !== this);
  }
  fire() {
    const entries = [...this.targets].map((target) => ({ target })) as ResizeObserverEntry[];
    this.callback(entries, this as unknown as ResizeObserver);
  }
}

function fireResizeObservers() {
  for (const observer of FakeResizeObserver.instances) observer.fire();
}

/* two frames: anything a rAF callback queued has run by the second */
async function flushFrames() {
  await act(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
}

describe("useThreadPin", () => {
  beforeEach(() => {
    FakeResizeObserver.instances = [];
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  });

  it("hides the pill at the bottom and shows it once the reader scrolls up", async () => {
    const { container } = render(<Harness content="one" />);
    const thread = container.querySelector('[data-testid="thread"]') as HTMLElement;
    fakeScrollBox(thread, 1000);

    await waitFor(() => expect(thread.scrollTop).toBe(1000));
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();

    thread.scrollTop = 100;
    fireEvent.scroll(thread);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
  });

  it("keeps following when late-measured content shifts the thread by itself", async () => {
    const { container } = render(<Harness content="one" />);
    const thread = container.querySelector('[data-testid="thread"]') as HTMLElement;
    const box = fakeScrollBox(thread, 1000);
    await waitFor(() => expect(thread.scrollTop).toBe(1000));

    /* an earlier turn turns out shorter: height and position both drop, untouched */
    box.grow(-200);
    thread.scrollTop = 300;
    fireEvent.scroll(thread);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
    await flushFrames();
    expect(thread.scrollTop).toBe(800);
  });

  it("lets go when the reader wheels up, even while the reply is growing", async () => {
    const { container } = render(<Harness content="one" />);
    const thread = container.querySelector('[data-testid="thread"]') as HTMLElement;
    const box = fakeScrollBox(thread, 1000);
    await waitFor(() => expect(thread.scrollTop).toBe(1000));

    box.grow(200);
    fireEvent.wheel(thread, { deltaY: -120 });
    thread.scrollTop = 400;
    fireEvent.scroll(thread);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
  });

  it("keeps following while the reader is within the live-edge slack", async () => {
    const { container } = render(<Harness content="one" />);
    const thread = container.querySelector('[data-testid="thread"]') as HTMLElement;
    fakeScrollBox(thread, 1000);
    await waitFor(() => expect(thread.scrollTop).toBe(1000));

    thread.scrollTop = 1000 - 300 - (THREAD_PIN_SLACK_PX - 1);
    fireEvent.scroll(thread);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });

  it("jumps back to the latest content and re-arms auto-follow", async () => {
    const { container, rerender } = render(<Harness content="one" />);
    const thread = container.querySelector('[data-testid="thread"]') as HTMLElement;
    const box = fakeScrollBox(thread, 1000);
    await waitFor(() => expect(thread.scrollTop).toBe(1000));

    /* the reader scrolls up: following is released */
    thread.scrollTop = 120;
    fireEvent.scroll(thread);
    fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull(),
    );
    expect(thread.scrollTop).toBe(1000);

    /* new content lands: the view sticks to it again */
    box.grow();
    rerender(<Harness content="two" />);
    await waitFor(() => expect(thread.scrollTop).toBe(1400));

    /* and scrolling up once more releases it again */
    thread.scrollTop = 300;
    fireEvent.scroll(thread);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
  });

  it("re-snaps when the thread grows without a new turn (pinned)", async () => {
    const { container } = render(<Harness content="one" />);
    const thread = container.querySelector('[data-testid="thread"]') as HTMLElement;
    const box = fakeScrollBox(thread, 1000);
    await waitFor(() => expect(thread.scrollTop).toBe(1000));

    /* a size change with no followKey change: a fold opens, a font lands,
       an image decodes. The viewport height is not a multiple of the line
       height, so leaving the old scrollTop straddles a line at the edge. */
    box.grow(400);
    fireResizeObservers();

    await waitFor(() => expect(thread.scrollTop).toBe(1400));
    /* the resting edge is the bottom: never above the max scroll */
    expect(thread.scrollTop).toBeGreaterThanOrEqual(
      thread.scrollHeight - thread.clientHeight,
    );
  });

  it("re-snaps when the pane shrinks under a pinned reader", async () => {
    const { container } = render(<Harness content="one" />);
    const thread = container.querySelector('[data-testid="thread"]') as HTMLElement;
    const box = fakeScrollBox(thread, 1000);
    await waitFor(() => expect(thread.scrollTop).toBe(1000));
    /* the reader sits exactly at the old bottom (a browser never stores more) */
    thread.scrollTop = thread.scrollHeight - thread.clientHeight;

    /* the viewport gets shorter (composer stack grew, window resized): the
       bottom is now further away than where the view sits, with no scroll
       event and no new turn to re-trigger the follow */
    box.setClientHeight(200);
    fireResizeObservers();

    await waitFor(() =>
      expect(thread.scrollTop).toBeGreaterThanOrEqual(
        thread.scrollHeight - thread.clientHeight,
      ),
    );
  });

  it("never moves an unpinned reader when the thread resizes", async () => {
    const { container } = render(<Harness content="one" />);
    const thread = container.querySelector('[data-testid="thread"]') as HTMLElement;
    const box = fakeScrollBox(thread, 1000);
    await waitFor(() => expect(thread.scrollTop).toBe(1000));

    thread.scrollTop = 120;
    fireEvent.scroll(thread);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();

    box.grow(400);
    fireResizeObservers();
    await flushFrames();

    /* reading old turns: the viewport's edge may sit anywhere, but the view
       never moves by itself */
    expect(thread.scrollTop).toBe(120);
  });

  it("swaps the status island for jump-to-latest instead of stacking them", async () => {
    const { container } = render(<Harness content="one" />);
    const thread = container.querySelector('[data-testid="thread"]') as HTMLElement;
    fakeScrollBox(thread, 1000);
    await waitFor(() => expect(thread.scrollTop).toBe(1000));

    /* at the live edge: the status island, no jump pill */
    expect(screen.getByTestId("status-island")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();

    /* scrolled up: the jump pill takes the slot, the island is gone */
    thread.scrollTop = 100;
    fireEvent.scroll(thread);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
    expect(screen.queryByTestId("status-island")).toBeNull();

    /* jumping back restores the island and retires the pill */
    fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
    await waitFor(() => expect(screen.getByTestId("status-island")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });
});
