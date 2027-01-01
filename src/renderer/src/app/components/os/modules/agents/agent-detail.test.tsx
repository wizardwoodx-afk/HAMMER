import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { engineSummary } from "@shared/engines";
import { resetAgentSettingsCache, setAgentEngine } from "@/lib/agent-settings";
import { resetEngineCache } from "@/lib/engines";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { AgentDetail } from "./agent-detail";

const agent: OsAgent = {
  id: "agt_label",
  name: "Vela",
  slug: "vela",
  title: "Release engineer",
  role: "engineer",
  department: "engineering",
  status: "active",
  description: "",
  bio: "",
  prompt: "",
  modelId: "claude-sonnet-4-5",
  temperature: 0.2,
  permissions: [],
  skills: [],
  tools: [],
  commands: [],
  connectors: [],
  accentIndex: 0,
  glyph: "V",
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
} as unknown as OsAgent;

function renderDetail(): void {
  render(
    <AgentDetail agent={agent} agents={[agent]} skills={[]} sessions={[]} connectors={[]} />,
  );
}

describe("agent detail engine label", () => {
  beforeEach(() => {
    resetAgentSettingsCache();
    resetEngineCache();
  });

  afterEach(() => {
    cleanup();
    setAgentEngine(agent.id, null);
    resetAgentSettingsCache();
    delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  });

  it("still shows the work role for a work agent and the personal role for a personal one", () => {
    setAgentEngine(agent.id, "work");
    renderDetail();
    expect(screen.getAllByText(/^Work$/).length).toBeGreaterThan(0);
    cleanup();

    setAgentEngine(agent.id, "personal");
    renderDetail();
    expect(screen.getAllByText(/^Home$/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Work$/)).toBeNull();
  });

  it("reads the role label from the bridge summary when one is served", async () => {
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      engines: {
        list: async () => [{ ...engineSummary("work"), roleLabel: "Bridge role" }],
      },
    };
    setAgentEngine(agent.id, "work");
    renderDetail();
    expect((await screen.findAllByText(/Bridge role/)).length).toBeGreaterThan(0);
  });

  it("holds no hardcoded role label literals", () => {
    const source = readFileSync(
      resolve(
        process.cwd(),
        "src/renderer/src/app/components/os/modules/agents/agent-detail.tsx",
      ),
      "utf8",
    );
    for (const literal of ["Home", "Work"]) {
      expect(source).not.toContain(`"${literal}"`);
      expect(source).not.toContain(`'${literal}'`);
      expect(source).not.toContain(`\`${literal}\``);
    }
  });
});
