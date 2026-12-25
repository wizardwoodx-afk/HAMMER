import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  AGENT_AVATAR_SIZE,
  AgentAvatar,
  agentAvatarPixels,
  agentAvatarSizeToken,
  avatarStatusDotSize,
  presenceDotTone,
} from "./index";

afterEach(cleanup);

describe("the one avatar scale", () => {
  it("is seven ascending rungs and nothing else", () => {
    const rungs = Object.values(AGENT_AVATAR_SIZE);
    expect(rungs).toEqual([18, 24, 30, 44, 64, 104, 148]);
    expect([...rungs].sort((a, b) => a - b)).toEqual(rungs);
    expect(new Set(rungs).size).toBe(rungs.length);
    for (const rung of rungs) expect(Number.isInteger(rung) && rung > 0).toBe(true);
  });

  it("resolves tokens to themselves and numbers to the nearest rung", () => {
    expect(agentAvatarSizeToken("xs")).toBe("xs");
    expect(agentAvatarSizeToken("md")).toBe("md");
    expect(agentAvatarSizeToken(18)).toBe("xs");
    expect(agentAvatarSizeToken(23)).toBe("sm");
    expect(agentAvatarSizeToken(31)).toBe("md");
    expect(agentAvatarSizeToken(38)).toBe("lg");
    expect(agentAvatarSizeToken(60)).toBe("xl");
    expect(agentAvatarSizeToken(1000)).toBe("3xl");
    expect(agentAvatarSizeToken(0)).toBe("xs");
    expect(agentAvatarPixels("md")).toBe(30);
    expect(agentAvatarPixels()).toBe(30);
    expect(agentAvatarPixels(38)).toBe(44);
  });

  it("sizes the presence dot from one formula, never under 6px", () => {
    expect(avatarStatusDotSize("xs")).toBe(6);
    expect(avatarStatusDotSize("sm")).toBe(6);
    expect(avatarStatusDotSize("md")).toBe(8);
    expect(avatarStatusDotSize("lg")).toBe(11);
    expect(avatarStatusDotSize("xl")).toBe(16);
    let previous = 0;
    for (const rung of Object.values(AGENT_AVATAR_SIZE)) {
      const dot = avatarStatusDotSize(rung);
      expect(dot).toBeGreaterThanOrEqual(6);
      expect(dot).toBeGreaterThanOrEqual(previous);
      previous = dot;
    }
  });

  it("keeps one presence vocabulary for the dot tone", () => {
    expect(presenceDotTone("running")).toBe("bg-ring");
    expect(presenceDotTone("idle")).toBe("bg-success");
    expect(presenceDotTone("attention")).toBe("bg-warning");
    expect(presenceDotTone("not-a-status")).toBe("bg-muted-foreground/60");
  });
});

describe("AgentAvatar, the one avatar root", () => {
  it("renders the glyph density as a decorative toned disc by default", () => {
    const { container } = render(
      <TooltipProvider>
        <AgentAvatar glyph="V" name="Vela" />
      </TooltipProvider>,
    );
    const root = container.querySelector("[data-avatar-primitive]");
    expect(root).toBeTruthy();
    expect(root?.getAttribute("data-avatar-variant")).toBe("glyph");
    expect(root?.getAttribute("data-avatar-size")).toBe("30");
    // only a drawn face is an agent avatar; a letter chip is not
    expect(root?.hasAttribute("data-agent-avatar")).toBe(false);
    expect(root?.textContent).toContain("V");
    cleanup();
    // a negative accent index still lands on the ramp instead of undefined
    const negative = render(
      <TooltipProvider>
        <AgentAvatar glyph="N" accentIndex={-1} />
      </TooltipProvider>,
    );
    expect(negative.container.querySelector("[data-avatar-primitive] > span")?.className).toContain(
      "bg-warning/12",
    );
  });

  it("renders the face density as the drawing layers only", () => {
    const { container } = render(
      <AgentAvatar variant="face" size={64} faceMeta={{ expression: "calm" }}>
        <span data-testid="drawn-face" />
      </AgentAvatar>,
    );
    const root = container.querySelector("[data-avatar-primitive]");
    expect(root?.getAttribute("data-avatar-variant")).toBe("face");
    expect(root?.getAttribute("data-avatar-size")).toBe("64");
    expect(root?.getAttribute("data-avatar-expression")).toBe("calm");
    expect(root?.hasAttribute("data-agent-avatar")).toBe(true);
    expect(container.querySelector("[data-testid='drawn-face']")).toBeTruthy();
    // decorative without a label, a named image with one
    expect(root?.getAttribute("aria-hidden")).toBe("true");
    cleanup();
    const named = render(<AgentAvatar variant="face" label="Avatar for Vela" />);
    expect(
      named.container.querySelector("[data-avatar-primitive]")?.getAttribute("aria-label"),
    ).toBe("Avatar for Vela");
  });

  it("renders the plate density on the shared frame", () => {
    const { container } = render(<AgentAvatar variant="plate" glyph="A" label="Atlas" />);
    const root = container.querySelector("[data-avatar-primitive]");
    expect(root?.getAttribute("data-avatar-variant")).toBe("plate");
    expect(root?.querySelector(".panel-inset")).toBeTruthy();
  });

  it("wears the same presence dot in every density", () => {
    for (const variant of ["glyph", "face", "plate"] as const) {
      const { container } = render(
        <AgentAvatar variant={variant} size="lg" status="running" glyph="V" />,
      );
      const root = container.querySelector("[data-avatar-primitive]");
      const dot = Array.from(root?.children ?? []).find(
        (child) => child.getAttribute("aria-hidden") === "true" && child.className.includes("rounded-full") && child.className.includes("ring-2"),
      ) as HTMLElement | undefined;
      expect(dot, variant).toBeTruthy();
      expect(dot?.style.width, variant).toBe("11px");
      cleanup();
    }
  });

  it("still speaks a glyph's status and tooltip", () => {
    const { container } = render(
      <TooltipProvider>
        <AgentAvatar glyph="V" name="Vela" status="in_progress" />
      </TooltipProvider>,
    );
    expect(container.querySelector(".sr-only")?.textContent).toBe("in progress");
    expect(container.querySelector("[data-avatar-primitive]")).toBeTruthy();
  });
});
