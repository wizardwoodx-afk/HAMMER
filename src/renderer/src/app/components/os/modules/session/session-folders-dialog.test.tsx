import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Task } from "@shared/types";
import { SessionFoldersDialog, expiryLabel } from "./session-folders-dialog";

const { toastSuccess } = vi.hoisted(() => ({ toastSuccess: vi.fn() }));
vi.mock("@/lib/orbit-toast", () => ({
  toast: Object.assign(vi.fn(), {
    success: toastSuccess,
    error: vi.fn(),
    message: vi.fn(),
  }),
}));

type WindowWithBridge = { selfimpulse?: unknown };

function installBridge(bridge: Record<string, unknown>): void {
  (window as unknown as WindowWithBridge).selfimpulse = bridge;
}

function taskWithFolders(
  folders: string[],
  folderExpiries?: Record<string, string>,
): Task {
  return {
    id: "task-1",
    title: "Session",
    objective: "",
    mode: "chat",
    status: "done",
    permissionMode: "manual",
    messages: [],
    steps: [],
    plan: [],
    artifacts: [],
    folders,
    folderExpiries,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  } as unknown as Task;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as WindowWithBridge).selfimpulse;
  toastSuccess.mockReset();
});

describe("expiryLabel", () => {
  it("is null without an expiry and names the instant when present", () => {
    expect(expiryLabel(undefined)).toBeNull();
    expect(expiryLabel("2026-12-25T10:00:00.000Z")).toContain("Access ends");
  });
});

describe("SessionFoldersDialog", () => {
  it("reads folders, sets an expiry, and removes behind a confirmation", async () => {
    const expiresAt = "2026-12-25T10:00:00.000Z";
    const getTask = vi.fn(async () => taskWithFolders(["C:/work"]));
    const setFolderExpiry = vi.fn(async () =>
      taskWithFolders(["C:/work"], { "C:/work": expiresAt }),
    );
    const removeFolder = vi.fn(async () => taskWithFolders([]));
    installBridge({ getTask, setFolderExpiry, removeFolder });

    render(
      <SessionFoldersDialog open onOpenChange={() => undefined} taskId="task-1" />,
    );

    expect(await screen.findByText("C:/work")).toBeTruthy();
    expect(screen.getAllByText("No expiry").length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText("Set expiry for C:/work"), {
      target: { value: "8" },
    });
    await waitFor(() =>
      expect(setFolderExpiry).toHaveBeenCalledWith("task-1", "C:/work", 8),
    );
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Folder expiry set", {
        description: "C:/work",
      }),
    );
    expect(screen.getByText(/Access ends/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove folder C:/work" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(removeFolder).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remove folder" }));
    await waitFor(() =>
      expect(removeFolder).toHaveBeenCalledWith("task-1", "C:/work"),
    );
    await waitFor(() => expect(screen.queryByText("C:/work")).toBeNull());
    expect(screen.getByText("No folders granted")).toBeTruthy();
  });

  it("keeps the folder when the confirmation is cancelled", async () => {
    const removeFolder = vi.fn();
    installBridge({
      getTask: vi.fn(async () => taskWithFolders(["C:/work"])),
      setFolderExpiry: vi.fn(),
      removeFolder,
    });
    render(
      <SessionFoldersDialog open onOpenChange={() => undefined} taskId="task-1" />,
    );
    await screen.findByText("C:/work");
    fireEvent.click(screen.getByRole("button", { name: "Remove folder C:/work" }));
    fireEvent.click(await screen.findByRole("button", { name: "Keep folder" }));
    expect(removeFolder).not.toHaveBeenCalled();
    expect(screen.getByText("C:/work")).toBeTruthy();
  });

  it("says when the folder controls are unavailable", () => {
    installBridge({});
    render(
      <SessionFoldersDialog open onOpenChange={() => undefined} taskId="task-1" />,
    );
    expect(screen.getByRole("status").textContent).toContain("unavailable in this build");
  });

  it("shows a read failure with a retry", async () => {
    const getTask = vi
      .fn()
      .mockRejectedValueOnce(new Error("Disk read failed."))
      .mockResolvedValueOnce(taskWithFolders([]));
    installBridge({
      getTask,
      setFolderExpiry: vi.fn(),
      removeFolder: vi.fn(),
    });
    render(
      <SessionFoldersDialog open onOpenChange={() => undefined} taskId="task-1" />,
    );
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Disk read failed.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No folders granted")).toBeTruthy();
    expect(getTask).toHaveBeenCalledTimes(2);
  });
});
