import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/* The zero-turn empty state is the first thing a new session shows. It must
   speak the product's identity ("your local AI team"). The redesign made it
   deliberately calm — the agent's face and name, no example cards — so this
   pins that absence too: suggestion cards are not to creep back in. */
describe("session empty state", () => {
  const emptySource = readFileSync(
    resolve(__dirname, "session-empty-state.tsx"),
    "utf8",
  );
  const identitySource = readFileSync(resolve(__dirname, "local-agent.ts"), "utf8");

  it("carries the product identity, not a generic 'Local assistant'", () => {
    expect(identitySource).not.toMatch(/Local assistant/);
    expect(identitySource).toMatch(/Your local coworker/);
  });

  it("stays calm: no suggestion cards, just the agent's presence", () => {
    const suggestions = emptySource.match(/label: "[^"]+"/g) ?? [];
    expect(suggestions.length).toBe(0);
    expect(emptySource).toMatch(/SessionEmptyStateProps/);
    /* the agent's real face, not an initials chip */
    expect(emptySource).toMatch(/AgentFace/);
    expect(emptySource).not.toMatch(/glyph=\{agent\.glyph\}/);
  });
});
