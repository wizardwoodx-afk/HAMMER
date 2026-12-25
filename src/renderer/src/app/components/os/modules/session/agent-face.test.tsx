import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { colourAtIndex } from "../agents/agent-avatar-data";
import { LOCAL_AGENT } from "./local-agent";
import { AgentFace, agentFaceColour, agentFaceSeed } from "./agent-face";

/* The session surfaces name an agent with its Blobatar face, never the
   initials chip - the chip survives only as the no-identity fallback. */

const AGENT = {
  ...LOCAL_AGENT,
  id: "teammate-ember",
  slug: "ember",
  name: "Ember",
  glyph: "E",
  accentIndex: 2,
};

afterEach(cleanup);

describe("agentFaceSeed", () => {
  it("prefers the id, then the slug, then the name", () => {
    expect(agentFaceSeed(AGENT)).toBe("teammate-ember");
    expect(agentFaceSeed({ ...AGENT, id: "" })).toBe("ember");
    expect(agentFaceSeed({ ...AGENT, id: "", slug: "" })).toBe("Ember");
    expect(agentFaceSeed({ ...AGENT, id: "", slug: "", name: "" })).toBe("");
  });
});

describe("agentFaceColour", () => {
  it("resolves the registry accent to its mineral tone", () => {
    expect(agentFaceColour(AGENT)).toBe(colourAtIndex(2).id);
  });
});

describe("AgentFace", () => {
  it("draws the Blobatar face for a real agent identity", () => {
    const { container } = render(<AgentFace agent={AGENT} size={24} />);
    expect(container.querySelector("[data-agent-avatar]")).toBeTruthy();
    expect(container.querySelector("[data-avatar-face]")).toBeTruthy();
    /* the initial never stands in for the face */
    expect(container.textContent).not.toContain("E");
  });

  it("is a named image when the caller asks for a label", () => {
    const { container } = render(<AgentFace agent={AGENT} label="Ember" />);
    expect(container.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
      "Ember",
    );
  });

  it("falls back to the initials chip only with no identity at all", () => {
    const nobody = { ...AGENT, id: "", slug: "", name: "", glyph: "" };
    const { container } = render(
      <TooltipProvider>
        <AgentFace agent={nobody} />
      </TooltipProvider>,
    );
    expect(container.querySelector("[data-agent-avatar]")).toBeNull();
    expect(container.textContent).toContain("?");
  });

  it("keeps a known glyph in that fallback", () => {
    const noSeed = { ...AGENT, id: "", slug: "", name: "" };
    const { container } = render(
      <TooltipProvider>
        <AgentFace agent={noSeed} />
      </TooltipProvider>,
    );
    expect(container.textContent).toContain("E");
  });
});
