import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ProgressRing, TagChip } from "./index";

afterEach(() => cleanup());

describe("primitives controls", () => {
  it("names a tag's remove button after the tag", () => {
    let removed = 0;
    render(createElement(TagChip, { onRemove: () => void removed++, children: "alpha" }));
    screen.getByRole("button", { name: "Remove alpha" }).click();
    expect(removed).toBe(1);
  });

  it("accepts an explicit remove label and falls back for non-text tags", () => {
    render(
      createElement(TagChip, {
        onRemove: () => undefined,
        removeLabel: "Remove filter",
        children: "alpha",
      }),
    );
    expect(screen.getByRole("button", { name: "Remove filter" })).toBeTruthy();
    cleanup();
    render(
      createElement(TagChip, {
        onRemove: () => undefined,
        children: createElement("strong", null, "beta"),
      }),
    );
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("exposes a progress ring as a named progressbar", () => {
    render(createElement(ProgressRing, { value: 0.42, label: "Context used" }));
    const bar = screen.getByRole("progressbar", { name: "Context used" });
    expect(bar.getAttribute("aria-valuenow")).toBe("42");
  });
});
