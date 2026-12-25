import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import type { OsMemoryDoc } from "@/lib/types/selfimpulse";
import { MemoryModule } from "./index";

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/orbit-toast", () => ({ toast: toastMocks }));

/* The empty library must not blame filters that are not set, and a failed
   boot read must say so instead of pretending the library is empty. */

const AT = "2026-12-18T09:00:00.000Z";

const doc: OsMemoryDoc = {
  id: "memory-1",
  title: "Launch notes",
  kind: "note",
  tags: ["launch"],
  updatedAt: AT,
  content: "Remember the launch checklist.",
  pinned: false,
  authorId: "agent-local",
  words: 5,
};

function seed(docs: OsMemoryDoc[], errors: Record<string, string> = {}): void {
  useOsBoot.setState((state) => ({
    data: { ...state.data, memoryDocs: docs },
    loaded: { ...state.loaded, memory: true },
    domainErrors: errors,
  }));
}

const savedNote = {
  id: doc.id,
  text: doc.content,
  scope: "global" as const,
  tags: [],
  source: "user" as const,
  createdAt: AT,
  updatedAt: AT,
};

beforeEach(() => {
  toastMocks.success.mockClear();
  toastMocks.error.mockClear();
  seed([]);
});

async function renderWithDoc(): Promise<void> {
  render(<TooltipProvider><MemoryModule /></TooltipProvider>);
  /* let the boot hydration settle, then seed the library the test inspects */
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  act(() => seed([doc]));
  /* the module keeps its filter state across mounts; clear any left by an earlier test */
  const reset = screen.queryByRole("button", { name: "Reset memory filters" });
  if (reset) fireEvent.click(reset);
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("MemoryModule", () => {
  it("says the library is empty - not that filters matched nothing - when no filter is set", async () => {
    render(<TooltipProvider><MemoryModule /></TooltipProvider>);

    expect(await screen.findByText("No memory yet")).toBeTruthy();
    expect(screen.queryByText("No docs match")).toBeNull();
  });

  it("blames the filters only when filters are actually narrowing the library", async () => {
    seed([doc]);
    render(<TooltipProvider><MemoryModule /></TooltipProvider>);

    fireEvent.change(await screen.findByLabelText("Search memory"), {
      target: { value: "zzz-no-such-doc" },
    });

    expect(await screen.findByText("No docs match")).toBeTruthy();
  });

  it("shows a failed memory read with a retry instead of an empty library", async () => {
    seed([], { memory: "memory store locked" });
    render(<TooltipProvider><MemoryModule /></TooltipProvider>);

    expect(await screen.findByText(/Could not read memory: memory store locked/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("No memory yet")).toBeNull());
  });

  it("requires a second confirming click before removing a saved memory", async () => {
    const removeMemory = vi.fn(async () => []);
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {
      removeMemory,
      listMemories: async () => [savedNote],
    };
    await renderWithDoc();

    fireEvent.click(await screen.findByRole("button", { name: "Remove saved memory: Launch notes" }));
    expect(removeMemory).not.toHaveBeenCalled();
    expect(screen.getByText("Remove this memory?")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(removeMemory).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remove saved memory: Launch notes" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));

    await waitFor(() => expect(removeMemory).toHaveBeenCalledWith("memory-1"));
    await waitFor(() =>
      expect(useOsBoot.getState().data.memoryDocs).toHaveLength(0),
    );
    expect(await screen.findByText("No memory yet")).toBeTruthy();
  });

  it("reports a refused removal and keeps the saved memory listed", async () => {
    const removeMemory = vi.fn(async () => {
      throw new Error("the memory store is locked");
    });
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {
      removeMemory,
      listMemories: async () => [savedNote],
    };
    await renderWithDoc();

    fireEvent.click(await screen.findByRole("button", { name: "Remove saved memory: Launch notes" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));

    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith(
        "Could not remove the memory",
        expect.objectContaining({ description: "the memory store is locked" }),
      ),
    );
    expect(useOsBoot.getState().data.memoryDocs).toHaveLength(1);
    expect(screen.getByText("Launch notes")).toBeTruthy();
  });

  it("shows removal as unavailable when the bridge does not expose removeMemory", async () => {
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {
      listMemories: async () => [savedNote],
    };
    await renderWithDoc();

    const button = await screen.findByRole("button", {
      name: "Remove saved memory: Launch notes",
    });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});
