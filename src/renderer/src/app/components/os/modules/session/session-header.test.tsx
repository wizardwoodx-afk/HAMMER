import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OsAgent, OsSessionDetail } from "@/lib/types/selfimpulse";
import { LOCAL_AGENT } from "./local-agent";
import { SessionHeader } from "./session-header";

/* The session title menu deletes every session (not only ones with a backend
   row), behind a confirm step; the identity line wears the agent's face and a
   zero-turn session reads idle, never running. */

const AGENT: OsAgent = {
  ...LOCAL_AGENT,
  id: "mate-vela",
  slug: "vela",
  name: "Vela",
  title: "Researcher",
  isPrimary: false,
  accentIndex: 1,
};

const SESSION: OsSessionDetail = {
  id: "task-1",
  agentId: AGENT.id,
  title: "A session",
  status: "done",
  source: "web",
  spaceId: null,
  labels: [],
  startedAt: "2026-12-22T10:00:00.000Z",
  updatedAt: "2026-12-22T10:05:00.000Z",
  turns: [],
  usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
  changeRequestId: null,
  computerId: null,
  starred: false,
  preview: "",
};

function renderHeader(overrides: Partial<Parameters<typeof SessionHeader>[0]> = {}) {
  const onDeleteSession = vi.fn();
  const utils = render(
    <SessionHeader
      session={SESSION}
      agent={AGENT}
      status="idle"
      isStreaming={false}
      starred={false}
      canStar={false}
      onToggleStar={() => {}}
      onCopyTranscript={() => {}}
      onExportTranscript={() => {}}
      onDeleteSession={onDeleteSession}
      openPanes={[]}
      frontPane={null}
      onOpenPane={() => {}}
      {...overrides}
    />,
  );
  return { ...utils, onDeleteSession };
}

afterEach(cleanup);

describe("SessionHeader", () => {
  it("reads Idle - no running indicator - for a zero-turn session", () => {
    const { container } = renderHeader();
    expect(screen.getByText("Idle")).toBeTruthy();
    expect(screen.queryByText("Running")).toBeNull();
    expect(screen.queryByText("Streaming")).toBeNull();
    /* the soft radar/spinner only renders for a live status */
    expect(container.querySelector(".si-word")).toBeNull();
  });

  it("wears the agent's Blobatar face in the identity line", () => {
    const { container } = renderHeader();
    expect(container.querySelector("[data-agent-avatar]")).toBeTruthy();
  });

  it("falls back to the agent's name when the session title is empty", () => {
    renderHeader({ session: { ...SESSION, title: "   " } });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Vela");
  });

  it("never leaves the agent line blank when the agent has no name", () => {
    renderHeader({
      agent: { ...AGENT, name: "", title: "Researcher" },
    });
    expect(screen.getByText("Researcher")).toBeTruthy();
  });

  it("offers Delete for a session with no backend row, and confirms first", async () => {
    const { onDeleteSession } = renderHeader();
    const trigger = screen.getByRole("button", { name: "Session actions" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("menuitem", { name: /Delete…/ }));
    expect(onDeleteSession).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete session" }));
    expect(onDeleteSession).toHaveBeenCalledTimes(1);
  });

  it("keeps Cancel from deleting", async () => {
    const { onDeleteSession } = renderHeader();
    const trigger = screen.getByRole("button", { name: "Session actions" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("menuitem", { name: /Delete…/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Cancel" }));
    expect(onDeleteSession).not.toHaveBeenCalled();
    expect(screen.queryByRole("menuitem", { name: "Delete session" })).toBeNull();
  });

  it("shows two controls and opens every side panel from one of them", async () => {
    const onOpenPane = vi.fn();
    renderHeader({ openPanes: ["files", "terminal"], frontPane: "files", onOpenPane });
    const tools = screen.getByRole("group", { name: "Session tools" });
    expect(tools.querySelectorAll("button")).toHaveLength(2);
    const beside = screen.getByRole("button", { name: "Open beside the chat" });
    fireEvent.pointerDown(beside, { button: 0, ctrlKey: false });
    fireEvent.click(beside);
    expect(await screen.findAllByRole("menuitem")).toHaveLength(7);
    expect(screen.getByRole("menuitem", { name: /Workspace files.*Showing/ })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /Terminal.*Open/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /^Context/ }));
    expect(onOpenPane).toHaveBeenCalledWith("context");
  });

  it("marks a pinned chat after its title instead of keeping a pin button out", () => {
    renderHeader({ canStar: true, starred: true });
    expect(screen.getByLabelText("Pinned")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /pin chat/i })).toBeNull();
  });
});
