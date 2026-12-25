import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { WorkspaceFilesView } from "./workspace-files";

type WindowWithBridge = { selfimpulse?: unknown };

afterEach(() => {
  cleanup();
  delete (window as unknown as WindowWithBridge).selfimpulse;
});

describe("WorkspaceFilesView explorer fallback", () => {
  it("shows an error instead of creating a duplicate explorer task when the task list cannot be read", async () => {
    const createTask = vi.fn(async () => ({ id: "explorer-new" }));
    (window as unknown as WindowWithBridge).selfimpulse = {
      listDirectory: vi.fn(async () => {
        throw new Error("session workspace gone");
      }),
      listTasks: vi.fn(async () => {
        throw new Error("task store offline");
      }),
      createTask,
    };

    render(<WorkspaceFilesView taskId="task-1" />);

    expect(await screen.findByText("Local files unavailable")).toBeTruthy();
    expect(screen.getByText(/Could not read the task list: task store offline/)).toBeTruthy();
    expect(createTask).not.toHaveBeenCalled();
  });

  it("reuses the explorer task when the task list is readable", async () => {
    const listDirectory = vi.fn(async (id: string) => {
      if (id === "task-1") throw new Error("not a real session yet");
      return { path: "C:/workspace", entries: [], truncated: false };
    });
    const createTask = vi.fn();
    (window as unknown as WindowWithBridge).selfimpulse = {
      listDirectory,
      listTasks: vi.fn(async () => [{ id: "explorer-1", title: "File explorer" }]),
      createTask,
    };

    render(<WorkspaceFilesView taskId="task-1" />);

    expect(await screen.findByText("This workspace is empty")).toBeTruthy();
    expect(listDirectory).toHaveBeenCalledWith("explorer-1", "");
    expect(createTask).not.toHaveBeenCalled();
  });
});
