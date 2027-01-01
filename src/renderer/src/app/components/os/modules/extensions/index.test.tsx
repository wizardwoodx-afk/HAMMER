import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ExtensionsModule } from "./index";

/* A rejected domain read is UNKNOWN: the tab shows an error row with a
   retry instead of the "No skills yet" empty state. */

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("ExtensionsModule", () => {
  it("renders a rejected skills read as an error row with a retry", async () => {
    const failing = vi.fn(async () => {
      throw new Error("skills index locked");
    });
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      listSkills: failing,
      marketplaceCatalog: async () => [],
      getSettings: async () => ({ mcpServers: [], channels: [] }),
      listMcp: async () => [],
      agentSystems: { hooksList: async () => [] },
    };

    render(<ExtensionsModule />);
    fireEvent.click(screen.getByRole("tab", { name: "Skills" }));

    expect(await screen.findByText(/Could not read skills: skills index locked/)).toBeTruthy();
    expect(screen.queryByText("No skills yet")).toBeNull();

    /* the bridge recovers: the retry re-reads and the error row clears */
    (window as unknown as { selfimpulse: { listSkills: unknown } }).selfimpulse.listSkills =
      vi.fn(async () => []);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(screen.queryByText(/Could not read skills/)).toBeNull());
    expect(screen.getByText("No skills yet")).toBeTruthy();
  });
});
