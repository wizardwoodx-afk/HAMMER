import { beforeEach, describe, expect, it } from "vitest";
import {
  AGENT_GROUPS_STORAGE_KEY,
  AGENTS_VIEW_DEFAULTS,
  parseAgentGroups,
  useAgentsView,
} from "./agents-view-store";

beforeEach(() => useAgentsView.getState().reset());

describe("agents view store", () => {
  it("holds the rail's search text", () => {
    expect(useAgentsView.getState().railQuery).toBe("");
    useAgentsView.getState().setRailQuery("vela");
    expect(useAgentsView.getState().railQuery).toBe("vela");
  });

  it("bumps the tab request nonce so the same tab can be requested twice", () => {
    expect(useAgentsView.getState().detailTabRequest).toBeNull();
    useAgentsView.getState().requestDetailTab("stats");
    const first = useAgentsView.getState().detailTabRequest;
    expect(first?.tab).toBe("stats");
    useAgentsView.getState().requestDetailTab("stats");
    const second = useAgentsView.getState().detailTabRequest;
    expect(second?.tab).toBe("stats");
    expect(second?.nonce).toBe((first?.nonce ?? 0) + 1);
  });

  it("still accepts a settings request (the always-visible settings surface)", () => {
    useAgentsView.getState().requestDetailTab("settings");
    expect(useAgentsView.getState().detailTabRequest?.tab).toBe("settings");
  });

  it("notes the newest created agent and resets cleanly", () => {
    useAgentsView.getState().noteAgentCreated("mate_atlas");
    expect(useAgentsView.getState().lastCreatedAgentId).toBe("mate_atlas");
    useAgentsView.getState().reset();
    expect(useAgentsView.getState()).toMatchObject(AGENTS_VIEW_DEFAULTS);
  });
});

describe("agent groups", () => {
  it("creates a group with a trimmed name, unique members and a selection", () => {
    const group = useAgentsView.getState().createGroup({
      name: "  Release crew  ",
      memberIds: ["a", "a", "b"],
    });
    expect(group.name).toBe("Release crew");
    expect(group.memberIds).toEqual(["a", "b"]);
    expect(group.colour).toBe("mineral");
    expect(group.createdAt).toBeTruthy();
    expect(group.updatedAt).toBe(group.createdAt);
    expect(useAgentsView.getState().groups).toHaveLength(1);
    expect(useAgentsView.getState().activeGroupId).toBe(group.id);
  });

  it("renames, recolours, adds and removes members, touching updatedAt", () => {
    const group = useAgentsView.getState().createGroup({ name: "Crew", memberIds: ["a"] });
    useAgentsView.getState().renameGroup(group.id, "  Core crew ");
    useAgentsView.getState().recolourGroup(group.id, "rose");
    useAgentsView.getState().addGroupMember(group.id, "b");
    useAgentsView.getState().addGroupMember(group.id, "b");
    useAgentsView.getState().removeGroupMember(group.id, "a");

    const updated = useAgentsView.getState().groups[0]!;
    expect(updated.name).toBe("Core crew");
    expect(updated.colour).toBe("rose");
    expect(updated.memberIds).toEqual(["b"]);
    expect(new Date(updated.updatedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(updated.createdAt).getTime(),
    );
  });

  it("ignores an empty rename", () => {
    const group = useAgentsView.getState().createGroup({ name: "Crew" });
    useAgentsView.getState().renameGroup(group.id, "   ");
    expect(useAgentsView.getState().groups[0]?.name).toBe("Crew");
  });

  it("deletes a group and clears its selection", () => {
    const group = useAgentsView.getState().createGroup({ name: "Crew" });
    useAgentsView.getState().deleteGroup(group.id);
    expect(useAgentsView.getState().groups).toEqual([]);
    expect(useAgentsView.getState().activeGroupId).toBeNull();
  });

  it("persists groups to this window's storage and clears them on reset", () => {
    useAgentsView.getState().createGroup({ name: "Crew", memberIds: ["a"] });
    const stored = parseAgentGroups(
      JSON.parse(window.localStorage.getItem(AGENT_GROUPS_STORAGE_KEY) ?? "null"),
    );
    expect(stored).toHaveLength(1);
    expect(stored[0]?.name).toBe("Crew");

    useAgentsView.getState().reset();
    expect(
      parseAgentGroups(
        JSON.parse(window.localStorage.getItem(AGENT_GROUPS_STORAGE_KEY) ?? "null"),
      ),
    ).toEqual([]);
  });

  it("parses persisted groups tolerantly", () => {
    expect(parseAgentGroups(null)).toEqual([]);
    expect(parseAgentGroups({ nope: true })).toEqual([]);
    const parsed = parseAgentGroups([
      { id: "g1", name: " Crew ", memberIds: ["a", 3, "a"], colour: "rose", createdAt: "2026-01-01" },
      { id: "", name: "no id" },
      { id: "g2" },
      null,
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      id: "g1",
      name: "Crew",
      memberIds: ["a"],
      colour: "rose",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    });
  });
});
