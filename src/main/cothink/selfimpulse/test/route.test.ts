import { describe, expect, it } from "vitest";
import type { HandoffCapsule, SurfaceId } from "@co-think/contracts";
import {
  CO_THINK_TABS,
  deepLinkForCapsule,
  deepLinkForSurface,
  deepLinkKey,
  isCoThinkTab,
  isV5RouteKind,
  parseDeepLinkKey,
  V5_ROUTE_KINDS
} from "@co-think/selfimpulse";

function capsule(overrides: Partial<HandoffCapsule> = {}): HandoffCapsule {
  return {
    id: "handoff-1",
    createdAt: "2026-11-15T12:00:00.000Z",
    sourceApp: "co-think",
    runId: null,
    title: "Budget review",
    summary: "The budget run produced a verified draft and needs finance sign-off.",
    surface: "conversation",
    selfimpulseMode: "chat",
    positions: [],
    artifactIds: [],
    openQuestions: [],
    goalId: null,
    expiresAt: null,
    ...overrides
  };
}

describe("v5 deep links", () => {
  it("opens every Home surface inside the cothink route", () => {
    for (const surface of CO_THINK_TABS) {
      const link = deepLinkForSurface(surface);
      expect(link.route).toBe("cothink");
      expect(link.cothinkTab).toBe(surface);
      expect(link.label).toContain(surface.charAt(0).toUpperCase() + surface.slice(1));
    }
  });

  it("adds the open-question count to a capsule's note", () => {
    const link = deepLinkForCapsule(
      capsule({ surface: "activity", openQuestions: ["Who signs off?", "Which entity?"] })
    );
    expect(link.route).toBe("cothink");
    expect(link.cothinkTab).toBe("activity");
    expect(link.note).toContain("2 open questions");
  });

  it("round-trips a deep-link key", () => {
    const link = deepLinkForSurface("plan");
    const key = deepLinkKey(link);
    expect(key).toBe("cothink:plan");
    expect(parseDeepLinkKey(key)).toEqual(link);
  });

  it("parses non-cothink routes and rejects junk", () => {
    const parsed = parseDeepLinkKey("enterprise");
    expect(parsed?.route).toBe("enterprise");
    expect(parsed?.cothinkTab).toBeNull();
    expect(parseDeepLinkKey("nonsense")).toBeNull();
    expect(parseDeepLinkKey("cothink:nonsense")).toBeNull();
  });

  it("guards the route and tab vocabularies", () => {
    expect(isV5RouteKind("cothink")).toBe(true);
    expect(isV5RouteKind("nope")).toBe(false);
    expect(isCoThinkTab("controls")).toBe(true);
    expect(isCoThinkTab("nope")).toBe(false);
    expect(V5_ROUTE_KINDS).toContain("cothink");
  });
});

describe("surface coverage", () => {
  it("maps every SurfaceId the contracts define", () => {
    const surfaces: readonly SurfaceId[] = ["home", "conversation", "plan", "activity", "controls"];
    expect([...CO_THINK_TABS]).toEqual(surfaces);
  });
});