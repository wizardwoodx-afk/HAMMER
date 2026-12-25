import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ShimmerBone } from "./ShimmerBone";
import { LivingBone } from "./motion/living-bone";
import { OrbitBone } from "./motion/orbit-bone";
import { StreamText } from "./motion/stream-text";

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.motionMode;
});

const bone = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[data-component='shimmer-bone']")!;

describe("ShimmerBone", () => {
  it("is decorative for assistive tech by default", () => {
    const { container } = render(<ShimmerBone className="h-3 w-20" />);
    expect(bone(container).getAttribute("aria-hidden")).toBe("true");
  });

  it("can opt back into the accessibility tree", () => {
    const { container } = render(<ShimmerBone aria-hidden={false} className="h-3 w-20" />);
    expect(bone(container).getAttribute("aria-hidden")).toBe("false");
  });

  it("keeps the caller's reserved dimensions", () => {
    const { container } = render(<ShimmerBone className="h-3 w-20" />);
    expect(bone(container).className).toContain("h-3");
    expect(bone(container).className).toContain("w-20");
  });

  it("breathes on the one calm law when motion is allowed", () => {
    document.documentElement.dataset.motionMode = "full";
    const { container } = render(<ShimmerBone className="h-3 w-20" />);
    expect(bone(container).className).toContain("bone-calm");
  });

  it("holds a static fill under reduced motion", () => {
    document.documentElement.dataset.motionMode = "reduced";
    const { container } = render(<ShimmerBone className="h-3 w-20" />);
    const el = bone(container);

    expect(el.className).not.toContain("bone-calm");
    expect(el.className).toContain("os-bone");
    expect(el.className).toContain("bg-[var(--skeleton-base)]");
  });

  it("still reserves the box when static", () => {
    document.documentElement.dataset.motionMode = "reduced";
    const { container } = render(<ShimmerBone className="h-3 w-20" />);
    expect(bone(container).className).toContain("h-3");
    expect(bone(container).className).toContain("w-20");
  });

  it("drops the moving overlays from the media primitives under reduced motion", () => {
    document.documentElement.dataset.motionMode = "reduced";
    const { container } = render(
      <>
        <OrbitBone seed="orbit" className="size-8" />
        <LivingBone seed="hero" className="h-6 w-24" />
        <StreamText seed="line" className="h-3 w-32" />
      </>,
    );

    expect(container.querySelector(".bone-moon")).toBeNull();
    expect(container.querySelector(".bone-caret")).toBeNull();
    expect(container.querySelector(".bone-aurora")).toBeNull();
    expect(container.querySelector(".bone-tide")).toBeNull();
  });

  it("keeps the media primitives decorative and sized", () => {
    document.documentElement.dataset.motionMode = "full";
    const { container } = render(<OrbitBone seed="orbit" className="size-8" />);
    const media = container.querySelector<HTMLElement>("[data-slot='skeleton-media']")!;

    expect(media.getAttribute("aria-hidden")).toBe("true");
    expect(media.className).toContain("size-8");
    expect(media.className).toContain("shrink-0");
  });
});
