import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TaskSummary } from "@shared/types";
import { ArchivedSessions } from "./archived-sessions";

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@/lib/orbit-toast", () => ({
  toast: Object.assign(vi.fn(), {
    success: toastSuccess,
    error: toastError,
    message: vi.fn(),
  }),
}));

type WindowWithBridge = { selfimpulse?: unknown };

function installBridge(bridge: Record<string, unknown>): void {
  (window as unknown as WindowWithBridge).selfimpulse = bridge;
}

function archivedTask(id: string, title: string): TaskSummary {
  return {
    id,
    title,
    objective: "objective",
    status: "done",
    mode: "chat",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
    artifactsCount: 0,
    folders: [],
    pinned: false,
    archived: true,
    labels: ["research"],
  };
}

afterEach(() => {
  cleanup();
  delete (window as unknown as WindowWithBridge).selfimpulse;
  toastSuccess.mockReset();
  toastError.mockReset();
});

describe("ArchivedSessions", () => {
  it("lists archived tasks and restores one through the bridge", async () => {
    const listArchivedTasks = vi.fn(async () => [archivedTask("t-1", "Old thread")]);
    const setTaskArchived = vi.fn(async () => ({ id: "t-1", archived: false }));
    installBridge({ listArchivedTasks, setTaskArchived });
    const onRestored = vi.fn();
    render(<ArchivedSessions onRestored={onRestored} />);

    expect(await screen.findByText("Old thread")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore Old thread" }));

    await waitFor(() =>
      expect(setTaskArchived).toHaveBeenCalledWith("t-1", false),
    );
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
    expect(toastSuccess).toHaveBeenCalledWith("Session restored", {
      description: "Old thread",
    });
    expect(await screen.findByText("No archived sessions")).toBeTruthy();
  });

  it("keeps the row and reports a refused restore", async () => {
    const setTaskArchived = vi.fn(async () => {
      throw new Error("Task not found.");
    });
    installBridge({
      listArchivedTasks: vi.fn(async () => [archivedTask("t-1", "Old thread")]),
      setTaskArchived,
    });
    render(<ArchivedSessions />);
    await screen.findByText("Old thread");
    fireEvent.click(screen.getByRole("button", { name: "Restore Old thread" }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Could not restore the session", {
        description: "Task not found.",
      }),
    );
    expect(screen.getByText("Old thread")).toBeTruthy();
  });

  it("shows the empty state when nothing is archived", async () => {
    installBridge({ listArchivedTasks: vi.fn(async () => []) });
    render(<ArchivedSessions />);
    expect(await screen.findByText("No archived sessions")).toBeTruthy();
  });

  it("shows a read error with a retry that reloads", async () => {
    const listArchivedTasks = vi
      .fn()
      .mockRejectedValueOnce(new Error("Index unavailable."))
      .mockResolvedValueOnce([archivedTask("t-1", "Old thread")]);
    installBridge({ listArchivedTasks });
    render(<ArchivedSessions />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Index unavailable.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Old thread")).toBeTruthy();
  });

  it("says when the archive bridge is unavailable", async () => {
    installBridge({});
    render(<ArchivedSessions />);
    expect(await screen.findByText("Archive is unavailable")).toBeTruthy();
  });
});
