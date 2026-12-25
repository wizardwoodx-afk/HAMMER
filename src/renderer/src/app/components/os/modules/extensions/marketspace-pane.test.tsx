import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type {
  MarketspaceApplyResult,
  MarketspaceDetail,
  MarketspaceEntry,
} from "@shared/marketspace";
import { MarketspacePane } from "./marketspace-pane";

const ENTRIES: MarketspaceEntry[] = [
  {
    id: "atlas",
    kind: "design-system",
    name: "Atlas",
    description: "A reviewed grid and type scale.",
    version: "1.0.0",
    source: "builtin",
    trust: "reviewed",
    installed: false,
    updatedAt: "2026-10-25T00:00:00.000Z",
    capabilities: ["prompt:inject", "artifact:write"],
  },
  {
    id: "local-studio",
    kind: "design-system",
    name: "Local studio",
    description: "Saved in this workspace.",
    version: "1.0.0",
    source: "local",
    trust: "local",
    installed: true,
    updatedAt: "2026-12-01T00:00:00.000Z",
    capabilities: ["prompt:inject", "artifact:write"],
  },
];

function detailOf(entry: MarketspaceEntry): MarketspaceDetail {
  return {
    ...entry,
    design: "# Atlas\n\nGrid and type rules.",
    preview: "<!doctype html><html></html>",
    files: ["DESIGN.md", "preview.html", "manifest.json"],
  };
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

function setBridge(bridge: Record<string, unknown>): void {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = bridge;
}

describe("Extensions · Design systems", () => {
  it("reads entries, expands detail, installs, and removes with confirmation", async () => {
    let rows = ENTRIES.map((entry) => ({ ...entry }));
    const marketspaceList = vi.fn(async () => rows.map((entry) => ({ ...entry })));
    const marketspaceRead = vi.fn(async (id: string) => {
      const entry = rows.find((item) => item.id === id);
      return entry ? detailOf(entry) : null;
    });
    const marketspaceInstall = vi.fn(async (id: string) => {
      rows = rows.map((entry) => (entry.id === id ? { ...entry, installed: true } : entry));
      const installed = rows.find((entry) => entry.id === id)!;
      return detailOf(installed);
    });
    const marketspaceRemove = vi.fn(async (id: string) => {
      rows = rows.filter((entry) => entry.id !== id);
      return rows.map((entry) => ({ ...entry }));
    });
    setBridge({ marketspaceList, marketspaceRead, marketspaceInstall, marketspaceRemove });

    render(<MarketspacePane />);

    expect(await screen.findByText("Atlas")).toBeTruthy();
    expect(screen.getByText("Local studio")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show details for Atlas" }));
    await waitFor(() => expect(marketspaceRead).toHaveBeenCalledWith("atlas"));
    expect(await screen.findByText(/Grid and type rules/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Install Atlas" }));
    await waitFor(() => expect(marketspaceInstall).toHaveBeenCalledWith("atlas"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Install Atlas" })).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Remove Atlas" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove design system" }));

    await waitFor(() => expect(marketspaceRemove).toHaveBeenCalledWith("atlas"));
    await waitFor(() => expect(screen.queryByText("Atlas")).toBeNull());
    expect(screen.getByText("Local studio")).toBeTruthy();
  });

  it("applies an installed reviewed entry to a task and reports the result", async () => {
    const rows = ENTRIES.map((entry) =>
      entry.id === "atlas" ? { ...entry, installed: true } : { ...entry },
    );
    const result: MarketspaceApplyResult = {
      id: "atlas",
      directory: "workspaces/task-42/design-systems/atlas",
      files: ["DESIGN.md", "preview.html", "manifest.json"],
      overwritten: true,
    };
    const marketspaceApply = vi.fn(
      async (_taskId: string, _id: string, _overwrite?: boolean) => result,
    );
    setBridge({
      marketspaceList: vi.fn(async () => rows),
      marketspaceRead: vi.fn(async (id: string) => {
        const entry = rows.find((item) => item.id === id);
        return entry ? detailOf(entry) : null;
      }),
      marketspaceApply,
    });

    render(<MarketspacePane />);
    expect(await screen.findByText("Atlas")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Apply Atlas to a task" }));
    fireEvent.change(screen.getByLabelText("Task id for Atlas"), {
      target: { value: " task-42 " },
    });
    fireEvent.click(screen.getByLabelText("Overwrite existing files for Atlas"));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => expect(marketspaceApply).toHaveBeenCalledWith("task-42", "atlas", true));
    const status = (await screen.findByText("Applied to task")).closest("[role='status']");
    expect(status).toBeTruthy();
    expect(within(status as HTMLElement).getByText(/workspaces\/task-42\/design-systems\/atlas/)).toBeTruthy();
    expect(within(status as HTMLElement).getByText(/DESIGN.md, preview.html, manifest.json/)).toBeTruthy();
    expect(within(status as HTMLElement).getByText("Existing files were overwritten.")).toBeTruthy();
  });

  it("shows apply errors and unavailable bridge honestly", async () => {
    const rows = ENTRIES.map((entry) =>
      entry.id === "atlas" ? { ...entry, installed: true } : { ...entry },
    );
    const marketspaceApply = vi.fn(async () => {
      throw new Error("Task not found.");
    });
    setBridge({
      marketspaceList: vi.fn(async () => rows),
      marketspaceRead: vi.fn(async (id: string) => {
        const entry = rows.find((item) => item.id === id);
        return entry ? detailOf(entry) : null;
      }),
      marketspaceApply,
    });

    const { unmount } = render(<MarketspacePane />);
    expect(await screen.findByText("Atlas")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apply Atlas to a task" }));
    fireEvent.change(screen.getByLabelText("Task id for Atlas"), {
      target: { value: "missing-task" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      expect.stringContaining("Task not found."),
    );
    expect(marketspaceApply).toHaveBeenCalledWith("missing-task", "atlas", false);

    unmount();
    setBridge({
      marketspaceList: vi.fn(async () => rows),
      marketspaceRead: vi.fn(async (id: string) => {
        const entry = rows.find((item) => item.id === id);
        return entry ? detailOf(entry) : null;
      }),
    });
    render(<MarketspacePane />);
    expect(await screen.findByText("Atlas")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apply Atlas to a task" }));
    fireEvent.change(screen.getByLabelText("Task id for Atlas"), {
      target: { value: "task-42" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      expect.stringContaining("not available in this build"),
    );
  });

  it("says so honestly when the bridge is unavailable", async () => {
    setBridge({});
    render(<MarketspacePane />);
    expect(await screen.findByText("Design systems are not available in this build.")).toBeTruthy();
  });
});
