import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { useAgentsView } from "./agents-view-store";
import { AgentGroupDetail } from "./group-detail";

function makeAgent(id: string, name: string, title: string): OsAgent {
  return {
    id,
    name,
    slug: id,
    title,
    role: "specialist",
    department: "operations",
    status: "active",
    description: "",
    bio: "",
    prompt: "",
    modelId: "m",
    temperature: 0.2,
    permissions: [],
    skills: [],
    tools: [],
    commands: [],
    connectors: [],
    accentIndex: 0,
    glyph: name[0] ?? "A",
    stats: {
      sessionsCompleted: 0,
      successRate: 1,
      totalTokens: 0,
      totalCost: 0,
      avgTurnsPerSession: 0,
      avgSessionMinutes: 0,
      lastActiveAt: new Date(0).toISOString(),
    },
    createdAt: new Date(0).toISOString(),
    isPrimary: false,
    budgetPerSession: 0,
  };
}

const AGENTS = [
  makeAgent("a1", "Vela", "Release engineer"),
  makeAgent("a2", "Atlas", "Planner"),
  makeAgent("a3", "Nova", "Researcher"),
];

function Harness({
  onBack = vi.fn(),
  onOpenAgent = vi.fn(),
}: {
  onBack?: () => void;
  onOpenAgent?: (id: string) => void;
}) {
  const group = useAgentsView((state) =>
    state.groups.find((entry) => entry.id === state.activeGroupId),
  );
  if (!group) return null;
  return (
    <AgentGroupDetail group={group} agents={AGENTS} onBack={onBack} onOpenAgent={onOpenAgent} />
  );
}

beforeEach(() => {
  useAgentsView.getState().reset();
  useSelfImpulse.setState({
    activeModule: "agents",
    draftAgentId: null,
    composerDraft: "",
  });
});

afterEach(cleanup);

function openGroup(memberIds: string[] = ["a1", "a2"]): void {
  useAgentsView.getState().createGroup({ name: "Release crew", memberIds });
  render(<Harness />);
}

describe("AgentGroupDetail", () => {
  it("shows the member stack, count and each resolved member", () => {
    openGroup();
    expect(screen.getByRole("heading", { name: "Release crew" })).toBeTruthy();
    expect(screen.getByText(/2 members/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Vela from Release crew" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Atlas from Release crew" })).toBeTruthy();
  });

  it("adds an available agent and removes one from the group", () => {
    openGroup();
    fireEvent.click(screen.getByRole("button", { name: "Add agents to the group" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Nova to Release crew" }));

    expect(screen.getByRole("button", { name: "Remove Nova from Release crew" })).toBeTruthy();
    expect(useAgentsView.getState().groups[0]?.memberIds).toEqual(["a1", "a2", "a3"]);
    expect(screen.getByText(/3 members/)).toBeTruthy();
    // three members is the team size
    expect(screen.getByText("team")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove Vela from Release crew" }));
    expect(screen.queryByRole("button", { name: "Remove Vela from Release crew" })).toBeNull();
    expect(useAgentsView.getState().groups[0]?.memberIds).toEqual(["a2", "a3"]);
  });

  it("renames the group from the settings row", () => {
    openGroup();
    fireEvent.click(screen.getByRole("button", { name: "Rename the group" }));
    fireEvent.change(screen.getByLabelText("Group name"), {
      target: { value: "Core crew" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("heading", { name: "Core crew" })).toBeTruthy();
    expect(useAgentsView.getState().groups[0]?.name).toBe("Core crew");
  });

  it("deletes only after the inline confirmation", () => {
    const onBack = vi.fn();
    useAgentsView.getState().createGroup({ name: "Release crew", memberIds: [] });
    render(<Harness onBack={onBack} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete this group" }));
    expect(useAgentsView.getState().groups).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Delete group" }));
    expect(useAgentsView.getState().groups).toEqual([]);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("is honest about team dispatch and sends a task to one member's real chat", () => {
    openGroup(["a1", "a2", "a3"]);
    const dispatch = screen.getByRole("button", { name: "Dispatch to team" }) as HTMLButtonElement;
    expect(dispatch.disabled).toBe(true);
    expect(dispatch.getAttribute("title")).toContain("No team execution backend");
    expect(screen.getByText(/No team execution backend is wired/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Team task"), {
      target: { value: "Cut the release notes" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send to Atlas" }));
    expect(useSelfImpulse.getState().draftAgentId).toBe("a2");
    expect(useSelfImpulse.getState().composerDraft).toBe("Cut the release notes");
    expect(useSelfImpulse.getState().activeModule).toBe("session");
  });

  it("opens a member's agent page from the member list", () => {
    const onOpenAgent = vi.fn();
    useAgentsView.getState().createGroup({ name: "Release crew", memberIds: ["a1"] });
    render(<Harness onOpenAgent={onOpenAgent} />);
    fireEvent.click(screen.getByRole("button", { name: "Vela" }));
    expect(onOpenAgent).toHaveBeenCalledWith("a1");
  });
});
