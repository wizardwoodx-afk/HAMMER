import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalRequest } from "@shared/types";
import { useOrbitStore } from "@/lib/orbit-store";
import { useWaitingStore } from "@/lib/stores/waiting-store";
import { useNotices } from "@/lib/stores/notice-store";
import { useWork, type WorkRun } from "@/lib/work-record";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useOrgStore } from "../modules/organizations/org-store";
import { OrbitHost, formatElapsed } from "./orbit";

function host(): HTMLElement | null {
  return document.querySelector("[data-orbit-host]");
}

function makeRun(overrides: Partial<WorkRun> = {}): WorkRun {
  const now = Date.now();
  return {
    id: "task-run-1",
    title: "Refactor auth pipeline",
    agentId: "agent-a",
    status: "running",
    at: now - 74_000, // 01:14 elapsed
    updated: now,
    steps: [
      { id: "s1", tool: "read_file", title: "Reading auth.ts", kind: "read", state: "done", at: now - 70_000, end: now - 60_000 },
      { id: "s2", tool: "edit_file", title: "Updating token validator", kind: "write", state: "running", at: now - 55_000, end: null },
    ],
    helpers: [],
    tokens: 1200,
    ...overrides,
  };
}

function makeApproval(overrides: Partial<Pick<ApprovalRequest, "id" | "taskId" | "tool" | "title" | "summary" | "risk" | "allowAlways" | "createdAt">> = {}): ApprovalRequest {
  return {
    id: overrides.id ?? "appr-1",
    taskId: overrides.taskId ?? "task-appr-1",
    tool: overrides.tool ?? "shell_exec",
    title: overrides.title ?? "Run database migration",
    summary: overrides.summary ?? "Apply 004_add_audit_index.sql on local SQLite.",
    risk: overrides.risk ?? "medium",
    allowAlways: overrides.allowAlways ?? false,
    createdAt: overrides.createdAt ?? new Date().toISOString(),
  };
}

function resetStores(): void {
  useOrbitStore.getState().clear();
  useWaitingStore.getState().settleAll();
  useNotices.setState({ notices: [] });
  useWork.setState({ runs: {}, ready: true });
  useOrgStore.setState({ approvals: [] });
  useSelfImpulse.setState({ activeModule: "home", activeSessionId: null });
  document.documentElement.removeAttribute("data-motion-mode");
}

describe("OrbitHost Dynamic Island", () => {
  const respondApproval = vi.fn().mockResolvedValue(undefined);
  const stopTask = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    resetStores();
    respondApproval.mockReset().mockResolvedValue(undefined);
    stopTask.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("selfimpulse", {
      respondApproval,
      stopTask,
    });
  });

  afterEach(() => {
    cleanup();
    resetStores();
    vi.unstubAllGlobals();
  });

  it("formats elapsed durations with tabular padding", () => {
    expect(formatElapsed(0)).toBe("00:00");
    expect(formatElapsed(74_000)).toBe("01:14");
    expect(formatElapsed(3_665_000)).toBe("1:01:05");
    expect(formatElapsed(-5000)).toBe("00:00");
  });

  it("renders minimal anodized idle capsule and expands into honest status on click", async () => {
    render(<OrbitHost />);
    expect(host()?.getAttribute("data-island-state")).toBe("idle");
    const rest = document.querySelector(".si-orbit-rest") as HTMLButtonElement;
    expect(rest).toBeTruthy();
    expect(rest.querySelectorAll(".si-orbit-matrix-dot")).toHaveLength(9);

    fireEvent.click(rest);
    await waitFor(() => expect(host()?.getAttribute("data-island-state")).toBe("expanded"));
    expect(screen.getByText("All quiet")).toBeTruthy();
    expect(screen.getByText("Agents ready")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Collapse island" }));
    await waitFor(() => expect(host()?.getAttribute("data-island-state")).toBe("idle"));
  });

  it("enters compact state for 1 running task with waveform and mono elapsed timer", async () => {
    const run = makeRun();
    useWork.setState({ runs: { [run.id]: run }, ready: true });

    render(<OrbitHost />);
    expect(host()?.getAttribute("data-island-state")).toBe("compact");
    expect(document.querySelectorAll(".si-orbit-wave-bar")).toHaveLength(3);
    expect(document.querySelector(".si-orbit-ring")).toBeTruthy();
    expect(document.querySelector(".si-orbit-telemetry")?.textContent).toMatch(/^01:1[45]$/);

    // Expanding shows real step title, Open chat, and Stop wired to stopTask IPC
    fireEvent.click(document.querySelector(".si-orbit-compact-btn") as HTMLButtonElement);
    await waitFor(() => expect(host()?.getAttribute("data-island-state")).toBe("expanded"));
    expect(screen.getByText("Refactor auth pipeline")).toBeTruthy();
    expect(screen.getByText("Updating token validator")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(stopTask).toHaveBeenCalledWith("task-run-1"));
  });

  it("enters split state with detached companion bubble when 2+ activities are live", async () => {
    const run = makeRun();
    const request = makeApproval();
    useWork.setState({ runs: { [run.id]: run }, ready: true });
    useWaitingStore.getState().raise({
      id: request.id,
      kind: "approval",
      taskId: request.taskId,
      request,
    });

    render(<OrbitHost />);
    expect(host()?.getAttribute("data-island-state")).toBe("split");
    const companion = document.querySelector("[data-orbit-companion]") as HTMLButtonElement;
    expect(companion).toBeTruthy();
    expect(companion.getAttribute("aria-label")).toContain("Refactor auth pipeline");

    // Clicking companion bubble promotes secondary activity and opens expanded card
    fireEvent.click(companion);
    await waitFor(() => expect(host()?.getAttribute("data-island-state")).toBe("expanded"));
    expect(screen.getByText("Updating token validator")).toBeTruthy();
    // Switcher rail exposes both live activities
    const switcher = screen.getByRole("group", { name: "Live activities" });
    expect(switcher.querySelectorAll("button")).toHaveLength(2);
  });

  it("shows overflow count on companion bubble when 3+ activities run concurrently", () => {
    const run1 = makeRun({ id: "r1", title: "Task One" });
    const run2 = makeRun({ id: "r2", title: "Task Two" });
    const req = makeApproval();
    useWork.setState({ runs: { r1: run1, r2: run2 }, ready: true });
    useWaitingStore.getState().raise({
      id: req.id,
      kind: "approval",
      taskId: req.taskId,
      request: req,
    });

    render(<OrbitHost />);
    expect(host()?.getAttribute("data-island-state")).toBe("split");
    expect(document.querySelector(".si-orbit-companion-overflow")?.textContent).toBe("+1");
  });

  it("auto-expands on newly arriving approval and wires real Approve & Reject actions", async () => {
    render(<OrbitHost />);
    expect(host()?.getAttribute("data-island-state")).toBe("idle");

    const req = makeApproval();
    act(() => {
      useWaitingStore.getState().raise({
        id: req.id,
        kind: "approval",
        taskId: req.taskId,
        request: req,
      });
    });

    await waitFor(() => expect(host()?.getAttribute("data-island-state")).toBe("expanded"));
    expect(screen.getByText("Run database migration")).toBeTruthy();
    expect(screen.getByText("Apply 004_add_audit_index.sql on local SQLite.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(respondApproval).toHaveBeenCalledWith({ id: "appr-1", approved: true }),
    );
    await waitFor(() => expect(useWaitingStore.getState().items["appr-1"]).toBeUndefined());
    await waitFor(() => expect(host()?.getAttribute("data-island-state")).toBe("idle"));

    // Reject path
    const req2 = makeApproval({ id: "appr-2", title: "Delete temp cache" });
    act(() => {
      useWaitingStore.getState().raise({
        id: req2.id,
        kind: "approval",
        taskId: req2.taskId,
        request: req2,
      });
    });
    await waitFor(() => expect(screen.getByText("Delete temp cache")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() =>
      expect(respondApproval).toHaveBeenCalledWith({ id: "appr-2", approved: false }),
    );
    await waitFor(() => expect(useWaitingStore.getState().items["appr-2"]).toBeUndefined());
  });

  it("supports Escape and outside pointerdown collapse back to compact", async () => {
    const run = makeRun();
    useWork.setState({ runs: { [run.id]: run }, ready: true });
    render(<OrbitHost />);

    fireEvent.click(document.querySelector(".si-orbit-compact-btn") as HTMLButtonElement);
    await waitFor(() => expect(host()?.getAttribute("data-island-state")).toBe("expanded"));

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(host()?.getAttribute("data-island-state")).toBe("compact"));

    // Re-open and collapse via outside click
    fireEvent.click(document.querySelector(".si-orbit-compact-btn") as HTMLButtonElement);
    await waitFor(() => expect(host()?.getAttribute("data-island-state")).toBe("expanded"));
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(host()?.getAttribute("data-island-state")).toBe("compact"));
  });

  it("shows error notice with real Open and Dismiss actions", async () => {
    useNotices.setState({
      notices: [
        {
          id: "run:t-err",
          kind: "problem",
          taskId: "t-err",
          agentId: "agent-a",
          title: "Deploy check failed",
          body: "TypeScript exited with code 2",
          at: Date.now(),
          read: false,
        },
      ],
    });

    render(<OrbitHost />);
    expect(host()?.getAttribute("data-island-state")).toBe("compact");
    fireEvent.click(document.querySelector(".si-orbit-compact-btn") as HTMLButtonElement);
    await waitFor(() => expect(screen.getByText("Deploy check failed")).toBeTruthy());
    expect(screen.getByText("TypeScript exited with code 2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(useNotices.getState().notices[0]?.read).toBe(true));
    await waitFor(() => expect(host()?.getAttribute("data-island-state")).toBe("idle"));

    // Re-raise unread and test Open chat navigation
    useNotices.setState({
      notices: [
        {
          id: "run:t-err-2",
          kind: "problem",
          taskId: "t-err-2",
          agentId: "agent-a",
          title: "Build stalled",
          body: "No response from worker",
          at: Date.now(),
          read: false,
        },
      ],
    });
    await waitFor(() => expect(host()?.getAttribute("data-island-state")).toBe("compact"));
    fireEvent.click(document.querySelector(".si-orbit-compact-btn") as HTMLButtonElement);
    await waitFor(() => expect(screen.getByRole("button", { name: "Open" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(useSelfImpulse.getState().activeSessionId).toBe("t-err-2");
    expect(useSelfImpulse.getState().activeModule).toBe("session");
  });

  it("honors html[data-motion-mode='reduced'] cleanly", () => {
    document.documentElement.setAttribute("data-motion-mode", "reduced");
    render(<OrbitHost />);
    expect(host()?.getAttribute("data-reduced-motion")).toBe("true");
  });

  it("shows honest inline error when respondApproval rejects instead of settling silently", async () => {
    respondApproval.mockRejectedValueOnce(new Error("Bridge disconnected"));
    const req = makeApproval();
    useWaitingStore.getState().raise({
      id: req.id,
      kind: "approval",
      taskId: req.taskId,
      request: req,
    });
    render(<OrbitHost />);
    fireEvent.click(document.querySelector(".si-orbit-compact-btn") as HTMLButtonElement);
    await waitFor(() => expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Bridge disconnected"));
    expect(useWaitingStore.getState().items[req.id]).toBeTruthy();
  });
});
