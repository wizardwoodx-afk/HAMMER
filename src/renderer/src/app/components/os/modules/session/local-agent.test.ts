import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { DEFAULT_AGENT_NAME } from "@shared/identity";
import type { AgentSettings } from "@/lib/agent-settings";
import { useAgentsView } from "../agents/agents-view-store";
import { toTeammate } from "../agents/teammates";
import {
  accentIndexForHue,
  LOCAL_AGENT,
  lookupAgent,
  mergeAgentViews,
  preferredSessionAgentId,
  refreshAgentRegistry,
  resetAgentRegistryCache,
  resolveSessionAgent,
  useAgentRegistry,
} from "./local-agent";

/* The boot roster is empty by design in this build: identity must come from
   the live teammate registry, and an id nothing knows must stay itself. */

const NO_SETTINGS: AgentSettings = { engine: {} };

const nova = toTeammate({
  id: "mate_nova",
  name: "Nova",
  job: "Researcher",
  engineId: "work",
  status: "ready",
  avatarHue: 186,
  avatarGlyph: "round",
});
const forge = toTeammate({
  id: "mate_forge",
  name: "Forge",
  job: "Builder",
  status: "working",
});
if (!nova || !forge) throw new Error("fixture teammates must parse");

afterEach(() => {
  cleanup();
  resetAgentRegistryCache();
  useAgentsView.setState({ lastCreatedAgentId: null });
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("resolveSessionAgent", () => {
  it("shows the primary as an explicit default when no agent exists", () => {
    const identity = resolveSessionAgent({
      id: null,
      bootAgents: [],
      teammates: [],
      agentSettings: NO_SETTINGS,
    });
    expect(identity.agent.id).toBe(LOCAL_AGENT.id);
    expect(identity.isDefault).toBe(true);
    expect(identity.unresolvedId).toBeUndefined();
  });

  it("prefers the owner's roster over the local placeholder", () => {
    const identity = resolveSessionAgent({
      id: null,
      bootAgents: [],
      teammates: [nova],
      agentSettings: NO_SETTINGS,
    });
    expect(identity.agent.name).toBe("Nova");
    expect(identity.isDefault).toBe(false);
  });

  it("resolves a created teammate from the registry with its engine", () => {
    const identity = resolveSessionAgent({
      id: "mate_nova",
      bootAgents: [],
      teammates: [nova],
      agentSettings: NO_SETTINGS,
    });
    expect(identity.agent.name).toBe("Nova");
    expect(identity.engineId).toBe("work");
    expect(identity.isDefault).toBe(false);
  });

  it("falls back to the operator's stored engine when the registry omits it", () => {
    const identity = resolveSessionAgent({
      id: "mate_forge",
      bootAgents: [],
      teammates: [forge],
      agentSettings: { engine: { mate_forge: "personal" } },
    });
    expect(identity.agent.name).toBe("Forge");
    expect(identity.engineId).toBe("personal");
  });

  it("never wears another agent's identity for an id no roster knows", () => {
    const identity = resolveSessionAgent({
      id: "mate_ghost",
      bootAgents: [],
      teammates: [nova],
      agentSettings: NO_SETTINGS,
    });
    expect(identity.agent.name).toBe("mate_ghost");
    expect(identity.agent.name).not.toBe(LOCAL_AGENT.name);
    expect(identity.unresolvedId).toBe("mate_ghost");
    expect(identity.isDefault).toBe(false);
  });

  it("prefers a manifest agent over a registry entry with the same id", () => {
    const manifest = { ...LOCAL_AGENT, id: "mate_nova", name: "Nova (manifest)" };
    const identity = resolveSessionAgent({
      id: "mate_nova",
      bootAgents: [manifest],
      teammates: [nova],
      agentSettings: NO_SETTINGS,
    });
    expect(identity.agent.name).toBe("Nova (manifest)");
    expect(identity.engineId).toBe("work");
  });

  it("shows the owner's primary coworker instead of the local placeholder", () => {
    const primary = toTeammate({
      id: "mate_vela",
      name: "Vela",
      job: "Lead",
      isPrimary: true,
    });
    if (!primary) throw new Error("fixture teammate must parse");
    const identity = resolveSessionAgent({
      id: null,
      bootAgents: [],
      teammates: [nova, primary],
      agentSettings: NO_SETTINGS,
    });
    expect(identity.agent.id).toBe("mate_vela");
    expect(identity.agent.name).toBe("Vela");
    /* an agent the owner made is not marked as the local default */
    expect(identity.isDefault).toBe(false);
  });
});

describe("preferredSessionAgentId", () => {
  it("keeps a specific agent the session names", () => {
    expect(
      preferredSessionAgentId({
        sessionAgentId: "mate_nova",
        persistedAgentId: "mate_forge",
        draftAgentId: "mate_atlas",
      }),
    ).toBe("mate_nova");
  });

  it("prefers the persisted history over a stale draft when the session names only the primary", () => {
    expect(
      preferredSessionAgentId({
        sessionAgentId: LOCAL_AGENT.id,
        persistedAgentId: "mate_forge",
        draftAgentId: "mate_atlas",
      }),
    ).toBe("mate_forge");
  });

  it("uses the draft for a brand-new session with no history", () => {
    expect(
      preferredSessionAgentId({
        sessionAgentId: LOCAL_AGENT.id,
        draftAgentId: "mate_atlas",
      }),
    ).toBe("mate_atlas");
  });

  it("falls back to the session id when nothing specific exists", () => {
    expect(preferredSessionAgentId({ sessionAgentId: LOCAL_AGENT.id })).toBe(
      LOCAL_AGENT.id,
    );
    expect(preferredSessionAgentId({})).toBeNull();
  });
});

describe("the shared teammate registry read", () => {
  it("resolves created teammates through agentSystems.status()", async () => {
    const status = vi.fn(async () => ({
      teammates: [
        {
          id: "mate_nova",
          name: "Nova",
          job: "Researcher",
          engineId: "work",
          status: "ready",
          avatarHue: 186,
          avatarGlyph: "round",
        },
      ],
    }));
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      agentSystems: { status },
    };

    await refreshAgentRegistry();

    expect(status).toHaveBeenCalledTimes(1);
    expect(lookupAgent("mate_nova")?.name).toBe("Nova");
  });

  it("is honest when the bridge is unavailable", async () => {
    await expect(refreshAgentRegistry()).resolves.toBeUndefined();
    expect(lookupAgent("mate_nova")).toBeUndefined();
  });

  it("re-reads when the agents module reports a creation", async () => {
    const status = vi.fn(async () => ({
      teammates: [{ id: "mate_nova", name: "Nova", job: "Researcher" }],
    }));
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      agentSystems: { status },
    };
    const { result } = renderHook(() => useAgentRegistry());
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(status).toHaveBeenCalledTimes(1);

    act(() => useAgentsView.getState().noteAgentCreated("mate_nova"));
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
  });
});

describe("presentation helpers", () => {
  it("names the local coworker as a coworker, never as the product", () => {
    expect(LOCAL_AGENT.name).toBe(DEFAULT_AGENT_NAME);
    expect(LOCAL_AGENT.name).not.toBe("SelfImpulse");
    expect(LOCAL_AGENT.slug).not.toBe("selfimpulse");
  });

  it("shows that coworker identity when no roster entry exists", () => {
    const identity = resolveSessionAgent({
      id: null,
      bootAgents: [],
      teammates: [],
      agentSettings: NO_SETTINGS,
    });
    expect(identity.agent.name).toBe(DEFAULT_AGENT_NAME);
    expect(identity.isDefault).toBe(true);
  });

  it("merges rosters by id, manifest first", () => {
    const merged = mergeAgentViews(
      [{ ...LOCAL_AGENT, id: "a", name: "Manifest A" }],
      [
        { ...LOCAL_AGENT, id: "a", name: "Registry A" },
        { ...LOCAL_AGENT, id: "b", name: "Registry B" },
      ],
    );
    expect(merged.map((entry) => entry.name)).toEqual(["Manifest A", "Registry B"]);
  });

  it("derives a stable accent from a stored hue", () => {
    expect(accentIndexForHue(186)).toBe(3);
    expect(accentIndexForHue(-1)).toBe(5);
  });
});
