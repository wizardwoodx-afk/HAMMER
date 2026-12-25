import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { OsAgent, OsSessionSummary } from "@/lib/types/selfimpulse";
import {
  AgentSidebarRow,
  agentToRow,
  compactTimeAgo,
  mergeAgentRows,
  presenceFromAgentStatus,
  presenceFromTeammateStatus,
  teammateToRow,
  unreadByAgent,
} from "./agent-sidebar-row";
import type { TeammateView } from "./teammates";

const AGENT: OsAgent = {
  id: "mate_vela",
  name: "Vela",
  slug: "vela",
  title: "Release engineer",
  role: "engineer",
  department: "engineering",
  status: "working",
  description: "Ships releases and watches CI.",
  bio: "",
  prompt: "",
  modelId: "claude-sonnet-4-5",
  temperature: 0.2,
  permissions: [],
  skills: [],
  tools: [],
  commands: [],
  connectors: [],
  accentIndex: 2,
  glyph: "V",
  stats: {
    sessionsCompleted: 2,
    successRate: 0.98,
    totalTokens: 1200,
    totalCost: 0.12,
    avgTurnsPerSession: 4,
    avgSessionMinutes: 3,
    lastActiveAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
  },
  createdAt: new Date(Date.now() - 3600_000).toISOString(),
  isPrimary: false,
  budgetPerSession: 2,
};

const TEAMMATE: TeammateView = {
  id: "mate_atlas",
  name: "Atlas",
  job: "Work assistant",
  engineId: "work",
  status: "working",
  avatarHue: 330,
  avatarGlyph: "sun",
  createdAt: new Date(Date.now() - 13 * 3600_000).toISOString(),
};

afterEach(cleanup);

describe("agent row model", () => {
  it("reads the manifest's status into the row's presence", () => {
    expect(presenceFromAgentStatus("working")).toBe("running");
    expect(presenceFromAgentStatus("error")).toBe("attention");
    expect(presenceFromAgentStatus("sleeping")).toBe("offline");
    expect(presenceFromAgentStatus("draft")).toBe("offline");
    expect(presenceFromAgentStatus("active")).toBe("idle");
    expect(presenceFromAgentStatus("waiting")).toBe("idle");
  });

  it("reads a live coworker's lifecycle into the same presence", () => {
    expect(presenceFromTeammateStatus("working")).toBe("running");
    expect(presenceFromTeammateStatus("paused")).toBe("offline");
    expect(presenceFromTeammateStatus("blocked")).toBe("attention");
    expect(presenceFromTeammateStatus(undefined)).toBe("idle");
  });

  it("formats compact elapsed time honestly", () => {
    const now = Date.parse("2026-12-22T12:00:00Z");
    expect(compactTimeAgo("2026-12-22T11:59:40Z", now)).toBe("now");
    expect(compactTimeAgo("2026-12-22T11:52:00Z", now)).toBe("8m");
    expect(compactTimeAgo("2026-12-22T04:00:00Z", now)).toBe("8h");
    expect(compactTimeAgo("2026-12-20T12:00:00Z", now)).toBe("2d");
    expect(compactTimeAgo("2026-09-01T12:00:00Z", now)).toBe("4mo");
    expect(compactTimeAgo("2024-12-22T12:00:00Z", now)).toBe("2y");
    expect(compactTimeAgo(undefined, now)).toBeUndefined();
    expect(compactTimeAgo("not a date", now)).toBeUndefined();
  });

  it("turns an agent into a row with a running subtitle and a stable shape", () => {
    const row = agentToRow(AGENT);
    expect(row).toMatchObject({
      id: AGENT.id,
      name: "Vela",
      subtitle: "Running",
      presence: "running",
      source: "manifest",
    });
    expect(row.colour).toBe("plum"); // accentIndex 2 -> coral, rose, plum
    expect(row.shape).toBe(agentToRow(AGENT).shape);
    expect(row.time).toBe("2h");

    const idle = agentToRow({ ...AGENT, status: "active" });
    expect(idle.subtitle).toBe("Release engineer");
  });

  it("turns a live coworker into a row", () => {
    const row = teammateToRow(TEAMMATE);
    expect(row).toMatchObject({
      id: "mate_atlas",
      name: "Atlas",
      presence: "running",
      source: "registry",
    });
    expect(row.colour).toBe("rose");
    expect(row.shape).toBe("petal");
    expect(row.time).toBe("13h");
  });

  it("merges manifest and registry rows without repeating an agent", () => {
    const manifest = [agentToRow(AGENT)];
    const registry = [teammateToRow(TEAMMATE), teammateToRow({ ...TEAMMATE, id: AGENT.id })];
    const merged = mergeAgentRows(manifest, registry);
    expect(merged.map((row) => row.id)).toEqual([AGENT.id, TEAMMATE.id]);
  });

  it("counts only real unread sessions, flagging the urgent ones", () => {
    const sessions = [
      { id: "s1", agentId: "a", status: "done" },
      { id: "s2", agentId: "a", status: "waiting" },
      { id: "s3", agentId: "b", status: "done" },
      { id: "s4", agentId: "b", status: "done" },
    ] as OsSessionSummary[];
    const unread = unreadByAgent(sessions, { s1: true, s2: true, s4: true });
    expect(unread.get("a")).toEqual({ count: 2, urgent: true });
    expect(unread.get("b")).toEqual({ count: 1, urgent: false });
    expect(unreadByAgent(sessions, {})).toEqual(new Map());
  });
});

describe("AgentSidebarRow", () => {
  it("is one button carrying the name, subtitle and selected state", () => {
    render(
      <AgentSidebarRow
        row={agentToRow(AGENT)}
        selected
        onOpen={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );
    const row = screen.getByRole("button", { name: /Vela/ });
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(row.getAttribute("title")).toContain("Vela");
  });

  it("shows the unread badge only above zero, in danger when urgent", () => {
    const { container, rerender } = render(
      <AgentSidebarRow
        row={{ ...agentToRow(AGENT), unread: 3 }}
        onOpen={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );
    const badge = screen.getByLabelText("3 unread");
    expect(badge.className).toContain("bg-foreground");

    rerender(
      <AgentSidebarRow
        row={{ ...agentToRow(AGENT), unread: 3, urgent: true }}
        onOpen={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );
    expect(container.querySelector(".bg-destructive")).toBeTruthy();

    rerender(
      <AgentSidebarRow
        row={{ ...agentToRow(AGENT), unread: 0 }}
        onOpen={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText(/unread/)).toBeNull();
  });

  it("opens the context menu with all five actions, disabled ones explained", async () => {
    render(
      <AgentSidebarRow row={agentToRow(AGENT)} onOpen={vi.fn()} onOpenSettings={vi.fn()} />,
    );
    fireEvent.contextMenu(screen.getByRole("button", { name: /Vela/ }));

    const open = await screen.findByRole("menuitem", { name: "Open" });
    expect(open.getAttribute("data-disabled")).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Agent settings" })).toBeTruthy();
    const duplicate = screen.getByRole("menuitem", { name: "Duplicate" });
    expect(duplicate.getAttribute("data-disabled")).not.toBeNull();
    expect(duplicate.getAttribute("title")).toContain("not exposed");
    expect(screen.getByRole("menuitem", { name: "Pause" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeTruthy();
  });

  it("runs the real actions when callbacks exist", async () => {
    const onDelete = vi.fn();
    render(
      <AgentSidebarRow
        row={agentToRow(AGENT)}
        onOpen={vi.fn()}
        onOpenSettings={vi.fn()}
        onDelete={onDelete}
      />,
    );
    fireEvent.contextMenu(screen.getByRole("button", { name: /Vela/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1));
  });

  it("roves with the arrow keys", () => {
    const onKeyNavigate = vi.fn();
    render(
      <AgentSidebarRow
        row={agentToRow(AGENT)}
        onOpen={vi.fn()}
        onOpenSettings={vi.fn()}
        onKeyNavigate={onKeyNavigate}
      />,
    );
    const row = screen.getByRole("button", { name: /Vela/ });
    fireEvent.keyDown(row, { key: "ArrowDown" });
    expect(onKeyNavigate).toHaveBeenCalledWith(1);
    fireEvent.keyDown(row, { key: "ArrowUp" });
    expect(onKeyNavigate).toHaveBeenCalledWith(-1);
  });
});
