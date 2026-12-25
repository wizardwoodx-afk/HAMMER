import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import { useChatHistoryStore } from "@/lib/stores/chat-history-store";
import { useAgentsView } from "@/components/os/modules/agents/agents-view-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { OsAgent, OsSessionSummary } from "@/lib/types/selfimpulse";
import { AppSidebar, type SidebarSessionRow } from "./app-sidebar";
import { groupChats, SETTLED_CAP } from "./column";

/* The column: the team, what waits, what runs, what was done, and the places
   at its foot. */

function bootSession(
  id: string,
  title: string,
  status: OsSessionSummary["status"],
  updatedAt: string,
  agentId = "agent-1",
): OsSessionSummary {
  return {
    id,
    agentId,
    title,
    status,
    source: "web",
    spaceId: null,
    labels: [],
    startedAt: updatedAt,
    updatedAt,
    turns: 1,
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    changeRequestId: null,
    computerId: null,
    starred: false,
    preview: "",
  };
}

function bootAgent(id: string, name: string): OsAgent {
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


const row = (id: string, status: string, updatedAt: string): SidebarSessionRow => ({ id, agentId: "a1", title: id, status, startedAt: updatedAt, updatedAt });

function renderSidebar(): HTMLElement {
  render(createElement(TooltipProvider, null, createElement(AppSidebar)));
  return document.body;
}

function seed(sessions: OsSessionSummary[] = [], agents: OsAgent[] = [bootAgent("a1", "Vela"), bootAgent("a2", "Atlas")]): void {
  useOsBoot.setState((s) => ({ data: { ...s.data, agents, sessions } }));
}

const ago = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString();

beforeEach(() => {
  localStorage.clear();
  useSessionListStore.setState({ renames: {}, deleted: {}, pinned: {}, unread: {} });
  useChatHistoryStore.setState({ sessions: [] });
  useSelfImpulse.setState({
    railExpanded: true,
    activeModule: "home",
    activeSessionId: null,
    sidebarAgentId: null,
    activeAgentId: null,
    agentsCreateOpen: false,
    shortcutsOpen: false,
    searchOpen: false,
  });
  useAgentsView.setState({ groups: [], activeGroupId: null });
  seed([], []);
});
afterEach(cleanup);

describe("which group a chat is in", () => {
  const noon = new Date(2026, 11, 24, 12).getTime();
  const at = (hours: number) => new Date(noon - hours * 3_600_000).toISOString();
  const know = (asking: string[] = [], pinned: string[] = []) => ({ asking: new Set(asking), isPinned: (r: SidebarSessionRow) => pinned.includes(r.id), now: noon });

  it("puts each chat in one group, the most pressing one", () => {
    const rows = [row("old", "done", at(80)), row("asks", "running", at(0.01)), row("runs", "running", at(0.01)), row("today", "done", at(2)), row("kept", "done", at(3)), row("before", "done", at(20))];
    expect(groupChats(rows, know(["asks"], ["kept"])).map((g) => [g.id, g.rows.map((r) => r.id)])).toEqual([
      ["waiting", ["asks"]],
      ["working", ["runs"]],
      ["pinned", ["kept"]],
      ["today", ["today"]],
      ["yesterday", ["before"]],
      ["earlier", ["old"]],
    ]);
  });

  it("caps settled chats and never a live one", () => {
    const rows = [...Array.from({ length: 20 }, (_, i) => row(`d${i}`, "done", at(1))), ...Array.from({ length: 15 }, (_, i) => row(`r${i}`, "running", at(0)))];
    const groups = groupChats(rows, know());
    expect(groups.find((g) => g.id === "today")?.rows).toHaveLength(SETTLED_CAP);
    expect(groups.find((g) => g.id === "working")?.rows).toHaveLength(15);
  });
});

describe("the column", () => {
  it("keeps its zones in one order", () => {
    renderSidebar();
    expect([...document.querySelectorAll("[data-sidebar-zone]")].map((el) => el.getAttribute("data-sidebar-zone"))).toEqual(["header", "work", "places"]);
  });

  it("lists running work before finished work, and no empty group", () => {
    seed([bootSession("live", "Live chat", "running", ago(0), "a1"), bootSession("done", "Finished chat", "done", ago(0.01), "a1")]);
    renderSidebar();
    const names = [...document.querySelectorAll("[data-group]")].map((el) => el.getAttribute("data-group"));
    expect(names[0]).toBe("working");
    expect(names).not.toContain("waiting");
    cleanup();
    seed([bootSession("done", "Finished chat", "done", ago(200), "a1")]);
    renderSidebar();
    expect(document.querySelector('[data-group="working"]')).toBeNull();
  });

  it("drills into an agent's chats from its tile, and its page from there", () => {
    seed([bootSession("s1", "Roadmap chat", "done", ago(1), "a1")]);
    renderSidebar();
    fireEvent.click(document.querySelector('[data-agent-nav-row="a1"]') as HTMLElement);
    /* the drill stays in the column, showing only this agent's chats */
    expect(useSelfImpulse.getState().activeModule).toBe("home");
    expect(screen.getByRole("region", { name: "Chats with Vela" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Roadmap chat/ }).length).toBeGreaterThan(0);
    /* the way back returns to the whole team */
    fireEvent.click(screen.getByRole("button", { name: /All agents/ }));
    expect(document.querySelector('[data-agent-nav-row="a1"]')).toBeTruthy();
    /* and the full page is one explicit step from the drill */
    fireEvent.click(document.querySelector('[data-agent-nav-row="a1"]') as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: /Open agent page/ }));
    expect(useSelfImpulse.getState().activeModule).toBe("agents");
    expect(useSelfImpulse.getState().activeAgentId).toBe("a1");
  });

  it("offers the first agent when there is none, and a new one after the rest", () => {
    renderSidebar();
    expect(screen.getByRole("button", { name: /Make your first agent/ })).toBeTruthy();
    cleanup();
    seed();
    renderSidebar();
    const team = screen.getByRole("list", { name: "Agents" });
    expect(within(team).getAllByRole("button").at(-1)?.getAttribute("aria-label")).toBe("New agent");
  });

  it("shows the whole team in the matrix, however large", () => {
    seed([], Array.from({ length: 12 }, (_, i) => bootAgent(`a${i}`, `Agent ${i}`)));
    renderSidebar();
    expect(document.querySelectorAll("[data-agent-nav-row]")).toHaveLength(12);
    expect(screen.queryByRole("button", { name: /^All$/ })).toBeNull();
  });

  it("starts a chat from a tile's corner, no arrange mode needed", () => {
    seed();
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "New chat with Vela" }));
    expect(useSelfImpulse.getState().draftAgentId).toBe("a1");
  });

  it("marks unread chats in words as well as colour", () => {
    seed([bootSession("s1", "Beta chat", "done", ago(1), "a1")]);
    useSessionListStore.setState({ unread: { s1: true } });
    renderSidebar();
    expect(within(screen.getByTitle("Beta chat")).getByRole("img", { name: "Unread" })).toBeTruthy();
  });

  it("marks one place, at the foot", () => {
    renderSidebar();
    const places = screen.getByRole("navigation", { name: "Places" });
    const lit = [...places.querySelectorAll('[aria-current="page"]')];
    expect(lit).toHaveLength(1);
    expect(lit[0]?.textContent).toContain("Home");
  });

  it("keeps the rest behind the account menu", async () => {
    renderSidebar();
    const account = screen.getByRole("button", { name: "Your account" });
    fireEvent.pointerDown(account, { button: 0, ctrlKey: false });
    expect(await screen.findByRole("menuitem", { name: /Settings/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /Keyboard shortcuts/ }));
    expect(useSelfImpulse.getState().shortcutsOpen).toBe(true);
  });

  it("deletes a working session from its row menu, exactly once, and keeps it gone", async () => {
    let emit: ((event: unknown) => void) | undefined;
    const bridge = {
      stopTask: vi.fn(async () => undefined),
      deleteTask: vi.fn(async () => undefined),
      onTaskEvent: vi.fn((cb: (event: unknown) => void) => {
        emit = cb;
        return () => {};
      }),
    };
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = bridge;
    const now = new Date().toISOString();
    useOsBoot.setState((s) => ({
      data: {
        ...s.data,
        agents: [bootAgent("a1", "Vela")],
        sessions: [bootSession("kill-me", "Kill me", "running", now, "a1")],
      },
    }));
    renderSidebar();

    const rowMenu = screen.getByLabelText("Actions for Kill me");
    fireEvent.pointerDown(rowMenu, { button: 0, ctrlKey: false });
    fireEvent.click(rowMenu);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete chat" }));

    await waitFor(() => expect(screen.queryByTitle("Kill me")).toBeNull());
    expect(bridge.stopTask).toHaveBeenCalledTimes(1);
    expect(bridge.stopTask).toHaveBeenCalledWith("kill-me");
    expect(bridge.deleteTask).toHaveBeenCalledTimes(1);

    /* the stop/delete publishes late task events: the deleted row must not
       ride them back into the working tray */
    act(() => {
      emit?.({
        type: "task",
        task: {
          id: "kill-me",
          title: "Kill me",
          objective: "x",
          status: "running",
          createdAt: now,
          updatedAt: now,
          pinned: false,
          labels: [],
        },
      });
    });
    expect(screen.queryByTitle("Kill me")).toBeNull();
    delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  });
});
