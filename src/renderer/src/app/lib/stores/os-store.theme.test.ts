import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSelfImpulse } from "./os-store";

/* The theme side-effect only blooms when the surface actually changes.
   These pin the guard: a no-op re-apply must never pay a full-page swap,
   while a real swap still wears the glaze and lands the attributes. */

const root = document.documentElement;

beforeEach(() => {
  vi.useFakeTimers();
  root.classList.remove("theme-fade", "dark");
  root.removeAttribute("data-theme");
  root.removeAttribute("data-radiance");
  useSelfImpulse.setState({ theme: "amoled", radiance: "bright" });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  root.classList.remove("theme-fade", "dark");
  root.removeAttribute("data-theme");
  root.removeAttribute("data-radiance");
});

describe("theme swap side-effect", () => {
  it("does not run the glaze when the live surface already matches", () => {
    root.setAttribute("data-theme", "amoled");
    root.setAttribute("data-radiance", "bright");
    root.classList.add("dark");

    useSelfImpulse.getState().setTheme("amoled");

    expect(root.classList.contains("theme-fade")).toBe(false);
  });

  it("glazes and lands the attributes on a real swap", () => {
    root.setAttribute("data-theme", "amoled");
    root.setAttribute("data-radiance", "bright");
    root.classList.add("dark");

    useSelfImpulse.getState().setTheme("paper");

    expect(root.getAttribute("data-theme")).toBe("paper");
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.classList.contains("theme-fade")).toBe(true);
  });

  it("does not bloom a radiance that is already worn", () => {
    root.setAttribute("data-radiance", "bright");

    useSelfImpulse.getState().setRadiance("bright");

    expect(root.classList.contains("theme-fade")).toBe(false);
  });
});
