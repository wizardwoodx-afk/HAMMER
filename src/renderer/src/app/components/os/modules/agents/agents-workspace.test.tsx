import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useOsBoot, type BootData } from "@/lib/stores/os-boot-store";
import type { OsAgent, OsSessionSummary } from "@/lib/types/selfimpulse";
import { AgentDetail } from "./agent-detail";
import { AgentsModule } from "./index";

const MOCK_AGENT: OsAgent = {
  id: "mate_vela",
  name: "Vela",
  slug: "vela",
  title: "Release engineer",
  role: "engineer",
  department: "engineering",
  status: "active",
  description: "Ships releases and watches CI.",
  bio: "Ships releases.",
  prompt: "Ship releases safely.",
  modelId: "claude-sonnet-4-5",
  temperature: 0.2,
  permissions: [],
  skills: [],
  tools: ["shell", "read"],
  commands: [],
  connectors: [],
  accentIndex: 0,
  glyph: "V",
  stats: {
    sessionsCompleted: 2,
    successRate: 0.98,
    totalTokens: 1200,
    totalCost: 0.12,
    avgTurnsPerSession: 4,
    avgSessionMinutes: 3,
    lastActiveAt: new Date(Date.now() - 60_000).toISOString(),
  },
  createdAt: new Date(Date.now() - 3600_000).toISOString(),
  isPrimary: false,
  budgetPerSession: 2,
};

let previousBoot: BootData;

beforeEach(() => {
  previousBoot = useOsBoot.getState().data;
  useOsBoot.setState({
    loaded: { ...useOsBoot.getState().loaded, agents: true },
    data: {
      ...previousBoot,
      agents: [MOCK_AGENT],
      departments: [],
      sessions: [],
      skills: [],
      connectors: [],
      models: [],
      providers: [],
    },
  });
  useSelfImpulse.setState({
    activeModule: "agents",
    activeAgentId: null,
    agentsCreateOpen: false,
    draftAgentId: null,
    composerDraft: "",
  });
  (window as unknown as { selfimpulse: unknown }).selfimpulse = {
    agentSystems: {
      status: vi.fn(async () => ({
        teammates: [
          {
            id: "mate_1",
            name: "Nova",
            job: "Researcher",
            engineId: "personal",
            status: "ready",
            createdAt: new Date(Date.now() - 120_000).toISOString(),
          },
          {
            id: "mate_2",
            name: "Forge",
            job: "Builder",
            engineId: "work",
            status: "working",
            createdAt: new Date(Date.now() - 60_000).toISOString(),
          },
        ],
      })),
    },
    proactiveList: vi.fn(async () => ({
      status: {
        config: { enabled: true, cadenceMinutes: 15 },
        watching: ["/workspace/app"],
      },
      items: [],
    })),
    proactiveSetLevel: vi.fn(async (level: string) => ({
      enabled: level !== "off",
      cadenceMinutes: 15,
    })),
  };
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  useOsBoot.setState({ data: previousBoot });
});

describe("AgentsModule store integration", () => {
  it("opens NewAgentPage when agentsCreateOpen is true in the store", async () => {
    useSelfImpulse.setState({ agentsCreateOpen: true });

    render(
      <TooltipProvider>
        <AgentsModule />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Create an agent" })).toBeTruthy();
    });
  });
});

describe("an agent's own page", () => {
  it("holds the composer, the chat history, the honest check-in line and the settings panel", async () => {
    render(
      <TooltipProvider>
        <AgentDetail
          agent={MOCK_AGENT}
          agents={[MOCK_AGENT]}
          skills={[]}
          sessions={[]}
          connectors={[]}
        />
      </TooltipProvider>,
    );

    // Prominent proactive status ("Check in on its own")
    await waitFor(() => {
      expect(screen.getByText(/Check in on its own: On · 15m/i)).toBeTruthy();
    });

    // Quick-composer + Chat with Vela
    const input = screen.getByLabelText("Message Vela");
    fireEvent.change(input, { target: { value: "Check latest release notes" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: false });

    expect(useSelfImpulse.getState().draftAgentId).toBe("mate_vela");
    expect(useSelfImpulse.getState().composerDraft).toBe("Check latest release notes");
    expect(useSelfImpulse.getState().activeModule).toBe("session");

    // the chats are what the page opens on
    expect(screen.getByRole("tab", { name: "Chats" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText(/No chats with Vela yet/)).toBeTruthy();

    // Docked DetailSettings is present beside the center view
    expect(screen.getByText("Agent settings")).toBeTruthy();
  });

  it("lists every chat this agent had, under its day, and opens one", () => {
    const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const chat = (id: string, title: string, days: number, agentId = "mate_vela") =>
      ({
        id, agentId, title, status: "done", source: "web", spaceId: null, labels: [],
        startedAt: at(days), updatedAt: at(days), turns: 3,
        usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
        changeRequestId: null, computerId: null, starred: false, preview: "",
      }) as unknown as OsSessionSummary;
    render(
      <TooltipProvider>
        <AgentDetail
          agent={MOCK_AGENT}
          agents={[MOCK_AGENT]}
          skills={[]}
          sessions={[chat("c1", "Cut the release", 0), chat("c2", "Old notes", 200), chat("c3", "Not hers", 0, "x")]}
          connectors={[]}
        />
      </TooltipProvider>,
    );
    expect(screen.getByRole("region", { name: "Today" }).textContent).toContain("Cut the release");
    expect(screen.getByRole("region", { name: "Earlier" }).textContent).toContain("Old notes");
    expect(screen.queryByText("Not hers")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Old notes/ }));
    expect(useSelfImpulse.getState().activeSessionId).toBe("c2");
  });

  it("puts the settings panel away and brings it back", () => {
    render(
      <TooltipProvider>
        <AgentDetail agent={MOCK_AGENT} agents={[MOCK_AGENT]} skills={[]} sessions={[]} connectors={[]} />
      </TooltipProvider>,
    );
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: true, media: q })) as unknown as typeof window.matchMedia;
    try {
      const key = screen.getByRole("button", { name: "Settings for Vela" });
      fireEvent.click(key);
      expect(screen.queryByText("Agent settings")).toBeNull();
      fireEvent.click(key);
      expect(screen.getByText("Agent settings")).toBeTruthy();
    } finally {
      window.matchMedia = original;
    }
  });
});
