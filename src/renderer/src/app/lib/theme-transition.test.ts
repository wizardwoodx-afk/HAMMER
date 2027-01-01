import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* theme-transition keeps module state (the last pointer, the swap
   generation, the injected sheet), so every test loads a fresh copy after
   resetModules and the DOM is scrubbed between tests. */

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/* drains the microtask queue without needing timers */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

const SWAP_ATTRIBUTE = "data-theme-swapping";
const SWAP_STYLE_ID = "theme-swap-quiet";

let reducedMotion = false;

function installMatchMedia(): void {
  window.matchMedia = ((query: string) => ({
    matches: reducedMotion,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

interface FakeTransition {
  startViewTransition: ReturnType<typeof vi.fn>;
  ready: Deferred<void>;
  finished: Deferred<void>;
  runUpdate: () => void;
}

function installViewTransition(): FakeTransition {
  const ready = deferred<void>();
  const finished = deferred<void>();
  let callback: (() => void) | null = null;
  const startViewTransition = vi.fn((cb: () => void) => {
    callback = cb;
    return {
      ready: ready.promise,
      finished: finished.promise,
      skipTransition: vi.fn(),
    };
  });
  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    writable: true,
    value: startViewTransition,
  });
  return {
    startViewTransition,
    ready,
    finished,
    runUpdate: () => callback?.(),
  };
}

interface FakeAnimation {
  animate: ReturnType<typeof vi.fn>;
  finished: Deferred<Animation>;
}

function installAnimate(): FakeAnimation {
  const finished = deferred<Animation>();
  const animate = vi.fn(() => ({ finished: finished.promise }));
  (document.documentElement as unknown as { animate: unknown }).animate = animate;
  return { animate, finished };
}

async function load() {
  vi.resetModules();
  return await import("./theme-transition");
}

beforeEach(() => {
  reducedMotion = false;
  installMatchMedia();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "startViewTransition");
  Reflect.deleteProperty(document.documentElement, "animate");
  document.documentElement.removeAttribute(SWAP_ATTRIBUTE);
  document.documentElement.classList.remove("theme-fade", "dark");
  document.getElementById(SWAP_STYLE_ID)?.remove();
});

describe("bloom geometry (pure)", () => {
  it("radiates far enough to cover the farthest corner", async () => {
    const { revealRadius } = await load();
    expect(revealRadius(0, 0, 1000, 800)).toBe(Math.hypot(1000, 800));
    expect(revealRadius(100, 100, 1000, 800)).toBe(Math.hypot(900, 700));
    expect(revealRadius(500, 400, 1000, 800)).toBe(Math.hypot(500, 400));
  });

  it("starts at the last touch, or the middle of the viewport", async () => {
    const { bloomOrigin } = await load();
    expect(bloomOrigin(null, 1000, 800)).toEqual({ x: 500, y: 400 });
    expect(bloomOrigin({ x: 12, y: 34 }, 1000, 800)).toEqual({ x: 12, y: 34 });
  });
});

describe("revealThemeChange doors", () => {
  it("switches instantly under reduced motion, with no view transition", async () => {
    reducedMotion = true;
    const vt = installViewTransition();
    const mod = await load();

    const apply = vi.fn();
    mod.revealThemeChange(apply);

    expect(apply).toHaveBeenCalledTimes(1);
    expect(vt.startViewTransition).not.toHaveBeenCalled();
    expect(document.documentElement.hasAttribute(SWAP_ATTRIBUTE)).toBe(false);
  });

  it("switches instantly when the app's own motion setting is Reduced", async () => {
    const vt = installViewTransition();
    const mod = await load();
    document.documentElement.setAttribute("data-motion-mode", "reduced");
    const apply = vi.fn();
    mod.revealThemeChange(apply);
    document.documentElement.removeAttribute("data-motion-mode");
    expect(apply).toHaveBeenCalledTimes(1);
    expect(vt.startViewTransition).not.toHaveBeenCalled();
  });

  it("falls back to the crossfade glaze when the API is missing", async () => {
    const mod = await load();

    const apply = vi.fn();
    mod.revealThemeChange(apply);

    expect(apply).toHaveBeenCalledTimes(1);
    expect(document.documentElement.classList.contains("theme-fade")).toBe(true);
    vi.advanceTimersByTime(500);
    expect(document.documentElement.classList.contains("theme-fade")).toBe(false);
  });

  it("blooms from the last pointer over a quiet frame", async () => {
    const vt = installViewTransition();
    const animation = installAnimate();
    const mod = await load();

    window.dispatchEvent(
      new MouseEvent("pointerdown", { clientX: 120, clientY: 80 }),
    );

    const apply = vi.fn();
    mod.revealThemeChange(apply);

    /* the mutation waits for the transition's update callback, and the
       quiet frame rides in with it (never on the old snapshot) */
    expect(apply).not.toHaveBeenCalled();
    expect(document.documentElement.hasAttribute(SWAP_ATTRIBUTE)).toBe(false);

    vt.runUpdate();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(document.documentElement.hasAttribute(SWAP_ATTRIBUTE)).toBe(true);

    vt.ready.resolve(undefined);
    await flushMicrotasks();

    expect(animation.animate).toHaveBeenCalledTimes(1);
    const [frames, options] = animation.animate.mock.calls[0] as [
      { "--si-wave": [string, string] },
      { duration: number; pseudoElement: string },
    ];
    const w = window.innerWidth;
    const h = window.innerHeight;
    const radius = Math.hypot(Math.max(120, w - 120), Math.max(80, h - 80));
    expect(frames["--si-wave"]).toEqual(["0px", `${radius + mod.WAVE_EDGE_PX}px`]);
    expect(document.documentElement.style.getPropertyValue("--si-wave-x")).toBe("120px");
    expect(document.documentElement.style.getPropertyValue("--si-wave-y")).toBe("80px");
    expect(options.duration).toBe(mod.BLOOM_DURATION_MS);
    expect(options.pseudoElement).toBe("::view-transition-new(root)");

    animation.finished.resolve(undefined as unknown as Animation);
    await flushMicrotasks();
    expect(document.documentElement.hasAttribute(SWAP_ATTRIBUTE)).toBe(false);
  });

  it("keeps the quiet frame when a superseded swap settles late", async () => {
    const first = installViewTransition();
    const firstAnimation = installAnimate();
    const mod = await load();

    mod.revealThemeChange(() => {});
    first.runUpdate();
    first.ready.resolve(undefined);
    await flushMicrotasks();
    expect(document.documentElement.hasAttribute(SWAP_ATTRIBUTE)).toBe(true);

    const second = installViewTransition();
    const secondAnimation = installAnimate();
    mod.revealThemeChange(() => {});
    second.runUpdate();
    expect(document.documentElement.hasAttribute(SWAP_ATTRIBUTE)).toBe(true);

    /* the older bloom settles after the newer swap began: it must not
       lift the quiet frame the newer one still owns */
    firstAnimation.finished.resolve(undefined as unknown as Animation);
    await flushMicrotasks();
    expect(document.documentElement.hasAttribute(SWAP_ATTRIBUTE)).toBe(true);

    second.ready.resolve(undefined);
    await flushMicrotasks();
    secondAnimation.finished.resolve(undefined as unknown as Animation);
    await flushMicrotasks();
    expect(document.documentElement.hasAttribute(SWAP_ATTRIBUTE)).toBe(false);
  });

  it("lifts the quiet frame when the transition is skipped", async () => {
    const vt = installViewTransition();
    const mod = await load();

    mod.revealThemeChange(() => {});
    vt.runUpdate();
    expect(document.documentElement.hasAttribute(SWAP_ATTRIBUTE)).toBe(true);

    vt.ready.reject(new Error("skipped"));
    await flushMicrotasks();
    expect(document.documentElement.hasAttribute(SWAP_ATTRIBUTE)).toBe(false);
  });

  it("injects its quieting sheet exactly once", async () => {
    const first = installViewTransition();
    installAnimate();
    const mod = await load();

    mod.revealThemeChange(() => {});
    first.runUpdate();

    const second = installViewTransition();
    installAnimate();
    mod.revealThemeChange(() => {});
    second.runUpdate();

    expect(document.querySelectorAll(`#${SWAP_STYLE_ID}`).length).toBe(1);
    const style = document.getElementById(SWAP_STYLE_ID);
    expect(style?.textContent).toContain(SWAP_ATTRIBUTE);
    expect(style?.textContent).toContain("transition-property: none");
  });
});
