import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AttendantProfile } from "@shared/attendant";
import { AttendantPanel } from "./attendant-panel";

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

function install(api: Record<string, unknown>) {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = api;
}

function profile(overrides: Partial<AttendantProfile> = {}): AttendantProfile {
  return {
    version: 1,
    observations: [
      {
        id: "att_1",
        category: "preference",
        claim: "Prefers short status updates",
        evidence: ["msg_1", "msg_2"],
        confidence: 0.8,
        sightings: 3,
        firstSeenAt: "2026-12-01T00:00:00.000Z",
        lastSeenAt: "2026-12-20T00:00:00.000Z",
        source: "inferred",
      },
    ],
    rules: {
      minSightings: 3,
      minConfidence: 0.55,
      staleAfterDays: 90,
      statedOnly: ["role", "goal"],
    },
    recordingEnabled: true,
    updatedAt: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

describe("AttendantPanel", () => {
  it("lists claims with category, evidence count and recording state", async () => {
    install({
      attendantList: async () => profile(),
      attendantRemove: async () => profile({ observations: [] }),
      attendantStated: async () => ({ action: "recorded" }),
      attendantCorrect: async () => ({ action: "rejected", reason: "no" }),
      attendantClearStale: async () => profile(),
      attendantSetRecording: async () => profile(),
    });

    render(<AttendantPanel />);

    expect(await screen.findByText("Prefers short status updates")).toBeTruthy();
    expect(screen.getByText("preference")).toBeTruthy();
    expect(screen.getByText("2 evidence items")).toBeTruthy();
    expect(
      screen.getByLabelText("Record observations automatically").getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("removes a claim through the bridge and updates the list", async () => {
    const remove = vi.fn(async () => profile({ observations: [] }));
    install({
      attendantList: async () => profile(),
      attendantRemove: remove,
      attendantStated: async () => ({ action: "recorded" }),
      attendantCorrect: async () => ({ action: "rejected", reason: "no" }),
      attendantClearStale: async () => profile(),
      attendantSetRecording: async () => profile(),
    });

    render(<AttendantPanel />);
    const deleteButton = await screen.findByRole("button", {
      name: "Delete claim: Prefers short status updates",
    });
    fireEvent.click(deleteButton);

    await waitFor(() => expect(remove).toHaveBeenCalledWith("att_1"));
    await waitFor(() =>
      expect(screen.queryByText("Prefers short status updates")).toBeNull(),
    );
    expect(screen.getByText(/Nothing recorded about you yet/)).toBeTruthy();
  });

  it("surfaces a rejected stated claim with the profile's reason", async () => {
    install({
      attendantList: async () => profile({ observations: [] }),
      attendantRemove: async () => profile({ observations: [] }),
      attendantStated: async () => ({ action: "rejected", reason: "A claim needs evidence." }),
      attendantCorrect: async () => ({ action: "rejected", reason: "no" }),
      attendantClearStale: async () => profile({ observations: [] }),
      attendantSetRecording: async () => profile(),
    });

    render(<AttendantPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Add claim" }));
    fireEvent.change(screen.getByLabelText("Claim"), {
      target: { value: "Works on release engineering" },
    });
    fireEvent.change(screen.getByLabelText("Evidence ids"), {
      target: { value: "msg_9" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save claim" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "A claim needs evidence.",
    );
  });
});
