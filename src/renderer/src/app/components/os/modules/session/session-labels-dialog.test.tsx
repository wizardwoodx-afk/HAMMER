import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Task } from "@shared/types";
import { SessionLabelsDialog, normalizeLabels } from "./session-labels-dialog";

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

function taskWithLabels(labels: string[]): Task {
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
    folders: [],
    labels,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  } as unknown as Task;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as WindowWithBridge).selfimpulse;
  toastSuccess.mockReset();
});

describe("normalizeLabels", () => {
  it("trims, drops empties, and folds case-insensitive duplicates", () => {
    expect(normalizeLabels([" Urgent ", "", "urgent", "Research"])).toEqual([
      "Urgent",
      "Research",
    ]);
  });
});

describe("SessionLabelsDialog", () => {
  it("saves the edited labels through setTaskLabels", async () => {
    const setTaskLabels = vi.fn(async () => taskWithLabels(["beta"]));
    installBridge({ setTaskLabels });
    const onOpenChange = vi.fn();
    const onSaved = vi.fn();
    render(
      <SessionLabelsDialog
        open
        onOpenChange={onOpenChange}
        taskId="task-1"
        labels={["alpha"]}
        onSaved={onSaved}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove label alpha" }));
    fireEvent.change(screen.getByLabelText("Add a label"), {
      target: { value: "beta" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("button", { name: "Save labels" }));

    await waitFor(() =>
      expect(setTaskLabels).toHaveBeenCalledWith("task-1", ["beta"]),
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(["beta"]));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(toastSuccess).toHaveBeenCalledWith("Labels saved");
  });

  it("refuses a duplicate label without calling the bridge", () => {
    const setTaskLabels = vi.fn();
    installBridge({ setTaskLabels });
    render(
      <SessionLabelsDialog
        open
        onOpenChange={() => undefined}
        taskId="task-1"
        labels={["alpha"]}
      />,
    );

    fireEvent.change(screen.getByLabelText("Add a label"), {
      target: { value: "ALPHA" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    expect(screen.getByRole("alert").textContent).toContain("already on this session");
    expect(setTaskLabels).not.toHaveBeenCalled();
  });

  it("says when the session has no backend row yet", () => {
    installBridge({});
    render(
      <SessionLabelsDialog
        open
        onOpenChange={() => undefined}
        labels={[]}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("not saved to the backend");
    expect(screen.getByRole("button", { name: "Save labels" }).hasAttribute("disabled")).toBe(true);
  });

  it("shows the backend refusal instead of claiming success", async () => {
    const setTaskLabels = vi.fn(async () => {
      throw new Error("Task not found.");
    });
    installBridge({ setTaskLabels });
    const onSaved = vi.fn();
    render(
      <SessionLabelsDialog
        open
        onOpenChange={() => undefined}
        taskId="task-1"
        labels={["alpha"]}
        onSaved={onSaved}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save labels" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("Task not found."),
    );
    expect(onSaved).not.toHaveBeenCalled();
  });
});
