import { describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { afterEach } from "vitest";
import {
  AVATAR_COLOURS,
  AVATAR_SHAPES,
  agentNameSeed,
  avatarColour,
  avatarShape,
  blobShapeForShape,
  colourAtIndex,
  colourForRegistryHue,
  nearestColourToHue,
  shapeForGlyph,
  shapeForSeed,
} from "./agent-avatar-data";
import {
  AGENT_AVATAR_SIZES,
  AgentAvatar,
  avatarSeed,
  avatarStatusDotSize,
  presenceWord,
} from "./agent-avatar";
import { AGENT_AVATAR_SIZE } from "@/components/os/primitives";
import { AVATAR_EXPRESSIONS } from "./avatar-layers/expression-layer";

afterEach(cleanup);

function renderAvatar(props: Parameters<typeof AgentAvatar>[0] = {}) {
  return render(<AgentAvatar {...props} />).container;
}

/** Each face owns its fill id, so the same drawing differs only by that id. */
const stable = (markup: string) => markup.replace(/agent-face-[\w-]+/g, "agent-face");

function faceMarkup(container: HTMLElement): string {
  const face = container.querySelector("[data-avatar-face]");
  expect(face).toBeTruthy();
  expect(face?.querySelector("svg")).toBeTruthy();
  return stable(face?.innerHTML ?? "");
}

describe("the avatar vocabulary", () => {
  it("carries exactly twelve mineral colours with unique ids, labels and fills", () => {
    expect(AVATAR_COLOURS).toHaveLength(12);
    expect(new Set(AVATAR_COLOURS.map((entry) => entry.id)).size).toBe(12);
    expect(new Set(AVATAR_COLOURS.map((entry) => entry.label)).size).toBe(12);
    expect(new Set(AVATAR_COLOURS.map((entry) => entry.hex)).size).toBe(12);
    for (const entry of AVATAR_COLOURS) {
      expect(entry.hex).toMatch(/^#[0-9A-F]{6}$/);
      expect(entry.hue).toBeGreaterThanOrEqual(0);
      expect(entry.hue).toBeLessThan(360);
    }
  });

  it("carries exactly eight silhouettes, each pinned to a real shape band", () => {
    expect(AVATAR_SHAPES).toHaveLength(8);
    expect(new Set(AVATAR_SHAPES.map((entry) => entry.id)).size).toBe(8);
    expect(new Set(AVATAR_SHAPES.map((entry) => entry.blobShape)).size).toBe(8);
    for (const entry of AVATAR_SHAPES) {
      expect(entry.blobShape).toBeGreaterThanOrEqual(0);
      expect(entry.blobShape).toBeLessThan(1);
    }
  });

  it("resolves entries by id with a safe fallback", () => {
    expect(avatarColour("coral").label).toBe("Coral");
    expect(avatarColour("missing").id).toBe(AVATAR_COLOURS[0].id);
    expect(avatarShape("drop").blobShape).toBe(blobShapeForShape("drop"));
    expect(avatarShape("missing").id).toBe(AVATAR_SHAPES[0].id);
  });

  it("rotates the palette by index, including negatives", () => {
    expect(colourAtIndex(0).id).toBe(AVATAR_COLOURS[0].id);
    expect(colourAtIndex(12).id).toBe(AVATAR_COLOURS[0].id);
    expect(colourAtIndex(-1).id).toBe(AVATAR_COLOURS[11].id);
  });

  it("resolves a registry hue to the nearest mineral colour", () => {
    expect(nearestColourToHue(340).id).toBe("rose");
    expect(nearestColourToHue(330).id).toBe("plum");
    expect(nearestColourToHue(258).id).toBe("violet");
    expect(nearestColourToHue(0).id).toBe("coral");
    // circular distance: 359 is one degree from Coral, not far from it
    expect(nearestColourToHue(359).id).toBe("coral");
  });

  it("keeps the eight registry hues distinct in the mineral palette", () => {
    const registryHues = [18, 43, 92, 152, 186, 210, 258, 330];
    const ids = registryHues.map((hue) => colourForRegistryHue(hue).id);
    expect(new Set(ids).size).toBe(registryHues.length);
    expect(colourForRegistryHue(18).id).toBe("coral");
    expect(colourForRegistryHue(330).id).toBe("rose");
    // any hue outside the registry still resolves, never undefined
    expect(colourForRegistryHue(47).id).toBe(nearestColourToHue(47).id);
  });

  it("maps the stored glyphs onto silhouettes and seeds the rest", () => {
    expect(shapeForGlyph("sun")).toBe("petal");
    expect(shapeForGlyph("hexagon")).toBe("hex");
    expect(shapeForSeed("mate_vela")).toBe(shapeForSeed("mate_vela"));
    expect(AVATAR_SHAPES.map((entry) => entry.id)).toContain(shapeForSeed("mate_vela"));
  });

  it("normalizes a typed name into one stable face seed", () => {
    expect(agentNameSeed("Atlas")).toBe("atlas");
    expect(agentNameSeed("  Atlas  ")).toBe("atlas");
    expect(agentNameSeed("Atlas  Prime")).toBe("atlas prime");
    expect(agentNameSeed("")).toBe("unnamed-agent");
    expect(agentNameSeed("   ")).toBe("unnamed-agent");
    // one letter is the whole difference
    expect(agentNameSeed("Atla")).not.toBe(agentNameSeed("Atlas"));
  });
});

describe("AgentAvatar", () => {
  it("declares only the seven rungs", () => {
    expect(AGENT_AVATAR_SIZES).toEqual([18, 24, 30, 44, 64, 104, 148]);
  });

  it("draws a procedural face at every sanctioned size", () => {
    for (const size of AGENT_AVATAR_SIZES) {
      const container = renderAvatar({ size });
      faceMarkup(container);
      cleanup();
    }
  });

  it("is deterministic from the agent seed and different across agents", () => {
    expect(avatarSeed("orb", "mineral", "mate_vela")).toBe("mate_vela");
    expect(avatarSeed("orb", "mineral")).toBe("agent-avatar:orb:mineral");
    expect(avatarSeed("orb")).toBe("agent-avatar:orb");
    expect(avatarSeed(undefined, "rose")).toBe("agent-avatar:rose");
    expect(avatarSeed()).toBe("agent-avatar");

    const first = faceMarkup(renderAvatar({ seed: "mate_vela" }));
    cleanup();
    const again = faceMarkup(renderAvatar({ seed: "mate_vela" }));
    cleanup();
    const other = faceMarkup(renderAvatar({ seed: "mate_atlas" }));
    expect(first).toBe(again);
    expect(first).not.toBe(other);
  });

  it("still renders a stored colour/shape override", () => {
    const orb = faceMarkup(renderAvatar({ shape: "orb", colour: "mineral", seed: "same" }));
    cleanup();
    const hex = faceMarkup(renderAvatar({ shape: "hex", colour: "mineral", seed: "same" }));
    cleanup();
    const rose = faceMarkup(renderAvatar({ shape: "orb", colour: "rose", seed: "same" }));
    expect(hex).not.toBe(orb);
    expect(rose).not.toBe(orb);
  });

  it("wears a status dot only when a status is passed", () => {
    expect(renderAvatar({ size: 30 }).querySelector(".bg-success")).toBeNull();
    const running = renderAvatar({ size: 30, status: "running" });
    const dot = running.querySelector(".agent-presence-glow") as HTMLElement;
    expect(dot).toBeTruthy();
    expect(dot.style.width).toBe(`${avatarStatusDotSize(30)}px`);
    expect(avatarStatusDotSize(30)).toBe(8);
  });

  it("draws through the one avatar primitive on the one size scale", () => {
    const container = renderAvatar();
    const root = container.querySelector("[data-agent-avatar]");
    expect(root?.getAttribute("data-avatar-variant")).toBe("face");
    expect(root?.getAttribute("data-avatar-size")).toBe("30");
    expect(AGENT_AVATAR_SIZES).toEqual(Object.values(AGENT_AVATAR_SIZE));
    cleanup();
    // a legacy numeric size snaps onto the nearest rung instead of inventing one
    const snapped = renderAvatar({ size: 38 });
    expect(snapped.querySelector("[data-agent-avatar]")?.getAttribute("data-avatar-size")).toBe(
      "44",
    );
  });

  it("is decorative without a label and a named image with one", () => {
    const bare = renderAvatar();
    expect(bare.querySelector('[role="img"]')).toBeNull();
    expect(bare.querySelector("[aria-hidden='true']")).toBeTruthy();
    const named = renderAvatar({ label: "Avatar for Vela" });
    expect(named.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
      "Avatar for Vela",
    );
  });

  it("speaks each presence state", () => {
    expect(presenceWord("running")).toBe("running");
    expect(presenceWord("attention")).toBe("needs attention");
  });
});

describe("AgentAvatar coat", () => {
  it("publishes the expression, keeps one look per name and can face you", () => {
    const first = renderAvatar({ size: 64, seed: "atlas" });
    expect(AVATAR_EXPRESSIONS.map((entry) => entry.id)).toContain(
      first.querySelector("[data-agent-avatar]")?.getAttribute("data-avatar-expression"),
    );
    const markup = stable(first.innerHTML);
    cleanup();
    expect(stable(renderAvatar({ size: 64, seed: "atlas" }).innerHTML)).toBe(markup);
    cleanup();
    expect(stable(renderAvatar({ size: 64, seed: "atla" }).innerHTML)).not.toBe(markup);
    cleanup();
    expect(stable(renderAvatar({ size: 64, seed: "atlas", gaze: "ahead" }).innerHTML)).not.toBe(markup);
  });
});
