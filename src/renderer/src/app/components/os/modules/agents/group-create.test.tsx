import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { useAgentsView } from "./agents-view-store";
import { AgentGroupCreate } from "./group-create";

function makeAgent(id: string, name: string): OsAgent {
  return {
    id,
    name,
    slug: id,
    title: "Specialist",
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

const AGENTS = [makeAgent("a1", "Vela"), makeAgent("a2", "Atlas")];

beforeEach(() => useAgentsView.getState().reset());
afterEach(cleanup);

describe("AgentGroupCreate", () => {
  it("creates a named group with the ticked members and closes", () => {
    const onCancel = vi.fn();
    render(<AgentGroupCreate agents={AGENTS} onCancel={onCancel} />);

    const create = screen.getByRole("button", { name: "Create group" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Group name"), { target: { value: "Release crew" } });
    expect(create.disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Add Vela" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Atlas" }));
    expect(screen.getByText("2 members selected")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Remove Atlas" }).getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(create);
    const group = useAgentsView.getState().groups[0];
    expect(group).toMatchObject({ name: "Release crew", memberIds: ["a1", "a2"] });
    expect(useAgentsView.getState().activeGroupId).toBe(group?.id);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("unticks a member and cancels without creating", () => {
    const onCancel = vi.fn();
    render(<AgentGroupCreate agents={AGENTS} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole("button", { name: "Add Vela" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Vela" }));
    expect(screen.getByText("0 members selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useAgentsView.getState().groups).toEqual([]);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
