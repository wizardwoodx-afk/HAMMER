import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { drawFace } from "./draw";
import { readFace } from "./spec";
import { plushSvg } from "../avatar-layers/plush-layer";
import { AgentAvatar } from "../agent-avatar";

/* A tracking gaze carries its moving parts in a `.si-pupils` group the
   stylesheet steers; static gazes never do. The avatar stamps the tracking
   hook on its face span so the shared loop can find it. */

afterEach(() => cleanup());

function specWith(eyes: string) {
  const spec = readFace("round.fleece.bead.smile.cat.tie.cobalt");
  if (!spec) throw new Error("fixture spec failed to parse");
  return { ...spec, eyes: eyes as typeof spec.eyes };
}

const FLAT =
  '<svg><g fill="url(#a)"><path d="M20 20H80V80H20Z"/><circle cx="50" cy="50" r="40"/></g><g fill="#000"/></svg>';

describe("tracking gaze markup", () => {
  it("wraps bead eyes in a pupils group only when tracking", () => {
    const spec = specWith("bead");
    expect(drawFace(spec, "t", { gaze: "track" })).toContain('class="si-pupils"');
    expect(drawFace(spec, "t", { gaze: "ahead" })).not.toContain("si-pupils");
    expect(drawFace(spec, "t", { gaze: "aside" })).not.toContain("si-pupils");
  });

  it("steers googly pupils inside their whites", () => {
    const spec = specWith("googly");
    const svg = drawFace(spec, "t", { gaze: "track" });
    expect(svg).toContain('class="si-pupils"');
    /* the whites stay outside the moving group */
    expect(svg.indexOf("#fbf8f0")).toBeLessThan(svg.indexOf("si-pupils"));
  });

  it("wraps the plush lid pair when tracking", () => {
    expect(plushSvg(FLAT, "#7FA653", "gaze-probe", "id")).not.toBeNull();
    const tracked = plushSvg(FLAT, "#7FA653", "gaze-probe", "id", { gaze: "track" });
    expect(tracked).toContain('class="si-pupils"');
    /* and a tracking plush face sits ahead, not turned aside */
    expect(tracked).not.toContain("rotate(-11)");
  });

  it("stamps data-gaze-track on the face span only for tracking gazes", () => {
    const { container, rerender } = render(<AgentAvatar seed="atlas" gaze="track" />);
    expect(container.querySelector("[data-gaze-track]")).toBeTruthy();
    rerender(<AgentAvatar seed="atlas" gaze="aside" />);
    expect(container.querySelector("[data-gaze-track]")).toBeNull();
  });
});
