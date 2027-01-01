import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DEFAULT_AGENT_NAME } from "@shared/identity";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { AgentCard } from "./agent-card";
import { teammateToOsAgent, toTeammate } from "./teammates";

function cardAgent(record: Record<string, unknown>): OsAgent {
  const view = toTeammate({ id: "mate_card", name: "Vela", ...record });
  expect(view).not.toBeNull();
  return teammateToOsAgent(view!);
}

afterEach(cleanup);

describe("AgentCard department chip", () => {
  it("shows the real department a roster reports", () => {
    render(<AgentCard agent={cardAgent({ department: "revenue" })} />);
    expect(screen.getByText("revenue")).toBeTruthy();
    expect(screen.queryByText("operations")).toBeNull();
  });

  it("shows no chip when no department is reported, never operations", () => {
    render(<AgentCard agent={cardAgent({})} />);
    expect(screen.queryByText("unassigned")).toBeNull();
    expect(screen.queryByText("operations")).toBeNull();
  });

  it("resolves a blank agent name instead of rendering an empty title", () => {
    render(<AgentCard agent={{ ...cardAgent({ department: "data" }), name: "" }} />);
    expect(screen.getByText(DEFAULT_AGENT_NAME)).toBeTruthy();
  });
});
