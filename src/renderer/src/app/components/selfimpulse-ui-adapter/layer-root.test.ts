import { afterEach, describe, expect, it } from "vitest";
import { ensureSiLayerRoot } from "./layer-root";

const ROOT_ID = "si-layer-root";

function root(): HTMLElement | null {
  return document.getElementById(ROOT_ID);
}

afterEach(() => {
  root()?.remove();
});

describe("ensureSiLayerRoot", () => {
  it("creates the shared layer root with the catalog scope when missing", () => {
    expect(root()).toBeNull();
    const created = ensureSiLayerRoot();
    expect(created).not.toBeNull();
    expect(root()).toBe(created);
    expect(created?.getAttribute("data-si-layer-root")).toBe("");
    expect(created?.classList.contains("si-ui-scope")).toBe(true);
    expect(document.body.contains(created)).toBe(true);
  });

  it("reuses an existing root instead of appending a second one", () => {
    const first = ensureSiLayerRoot();
    const second = ensureSiLayerRoot();
    expect(second).toBe(first);
    expect(document.querySelectorAll(`#${ROOT_ID}`)).toHaveLength(1);
  });

  it("adds the scope to a root selfimpulse-ui created before the entry ran", () => {
    const early = document.createElement("div");
    early.id = ROOT_ID;
    early.setAttribute("data-si-layer-root", "");
    document.body.appendChild(early);
    expect(early.classList.contains("si-ui-scope")).toBe(false);
    const scoped = ensureSiLayerRoot();
    expect(scoped).toBe(early);
    expect(early.classList.contains("si-ui-scope")).toBe(true);
  });
});
