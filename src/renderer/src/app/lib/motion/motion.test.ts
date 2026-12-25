import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installCarry } from "./carry";
import { isLaunched, landMessage, launchMessage } from "./send-flight";

const root = document.documentElement;
const animate = vi.fn(() => ({ cancel: vi.fn(), finished: new Promise(() => {}) }));

function place(el: Element, x: number, y: number, w: number, h: number) {
  el.getBoundingClientRect = () => new DOMRect(x, y, w, h);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  vi.stubGlobal(
    "DOMRect",
    class {
      constructor(
        public x: number,
        public y: number,
        public width: number,
        public height: number,
      ) {}
      get left() {
        return this.x;
      }
      get top() {
        return this.y;
      }
      get right() {
        return this.x + this.width;
      }
      get bottom() {
        return this.y + this.height;
      }
    },
  );
  Element.prototype.animate = animate as never;
  animate.mockClear();
  root.dataset.motionMode = "full";
  document.body.innerHTML = "";
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function type(text: string) {
  const field = document.createElement("textarea");
  place(field, 100, 600, 400, 40);
  launchMessage(text, field);
}
function bubble() {
  const el = document.createElement("div");
  place(el, 500, 100, 200, 40);
  document.body.append(el);
  return el;
}

describe("a sent message", () => {
  it("flies once, and only the message that was typed", () => {
    type("hello");
    expect(isLaunched("something else")).toBe(false);
    expect(landMessage(bubble(), "hello")).toBeTypeOf("function");
    expect(landMessage(bubble(), "hello")).toBeUndefined();
  });

  it("always shows the real message, even when the animation never ends", () => {
    type("hello");
    const el = bubble();
    landMessage(el, "hello");
    expect(el.style.opacity).toBe("0");
    vi.advanceTimersByTime(1000);
    expect(el.style.opacity).toBe("");
    expect(document.body.children).toHaveLength(1);
  });

  it("does not fly with reduced motion", () => {
    root.dataset.motionMode = "reduced";
    type("hello");
    expect(isLaunched("hello")).toBe(false);
  });
});

describe("carry", () => {
  async function openAgent() {
    const stop = installCarry();
    document.body.innerHTML = '<button><i data-carry="face:a"></i></button>';
    const button = document.querySelector("button")!;
    place(button.firstElementChild!, 40, 40, 44, 44);
    button.click();
    const next = document.createElement("i");
    next.dataset.carry = "face:a";
    place(next, 400, 80, 64, 64);
    button.replaceWith(next);
    await Promise.resolve();
    return { stop, next };
  }

  it("moves the pressed face and gives the real one back", async () => {
    const { stop, next } = await openAgent();
    expect(next.style.opacity).toBe("0");
    vi.advanceTimersByTime(1000);
    expect(next.style.opacity).toBe("");
    expect(document.querySelectorAll("[aria-hidden]")).toHaveLength(0);
    stop();
  });

  it("stays still with reduced motion", async () => {
    root.dataset.motionMode = "reduced";
    const { stop } = await openAgent();
    expect(animate).not.toHaveBeenCalled();
    stop();
  });
});
