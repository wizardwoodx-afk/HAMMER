import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { KnowledgeProposalView } from "@shared/types";
import { KnowledgeProposals } from "./proposals";

/* A failed pending-knowledge read is visible with a retry - the strip used
   to render nothing at all, as if the queue were empty. */

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

function proposal(): KnowledgeProposalView {
  return {
    id: "kp-1",
    title: "Launch checklist",
    summary: "The launch steps distilled from the doc.",
    sourceName: "launch.md",
    status: "proposed",
    dataHandling: "local",
  } as KnowledgeProposalView;
}

describe("KnowledgeProposals", () => {
  it("shows the read failure with a retry, then the queue", async () => {
    const knowledgeList = vi
      .fn()
      .mockRejectedValueOnce(new Error("knowledge db locked"))
      .mockResolvedValueOnce([proposal()]);
    (window as unknown as { selfimpulse: unknown }).selfimpulse = { knowledgeList };

    render(<KnowledgeProposals />);

    expect(await screen.findByText(/Could not read pending knowledge: knowledge db locked/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(screen.queryByText(/Could not read pending knowledge/)).toBeNull());
    expect(screen.getByText("Launch checklist")).toBeTruthy();
    expect(knowledgeList).toHaveBeenCalledTimes(2);
  });
});
