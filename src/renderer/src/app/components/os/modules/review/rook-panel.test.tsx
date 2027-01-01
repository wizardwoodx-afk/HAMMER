import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RookPanel } from "./rook-panel";

type WindowWithBridge = { selfimpulse?: unknown };

const baseStatus = {
  ready: true,
  permissionMode: "build" as const,
  executionTurns: 4,
  deliverablesCount: 2,
  changeRequestsCount: 1,
};

afterEach(() => {
  cleanup();
  delete (window as unknown as WindowWithBridge).selfimpulse;
});

describe("RookPanel", () => {
  it("shows status, deliverables and changes the permission mode", async () => {
    const rookSetPermission = vi.fn(async (mode: "plan" | "build" | "yolo") => ({
      activeRegime: mode,
    }));
    const rookStatus = vi.fn(async () => baseStatus);
    (window as unknown as WindowWithBridge).selfimpulse = {
      rookStatus,
      rookSetPermission,
      rookListDeliverables: vi.fn(async () => [
        {
          id: "deliverable_1",
          title: "Release notes draft",
          type: "document",
          content: "# Notes\n\nEverything shipped.",
          timestamp: Date.UTC(2026, 0, 2),
        },
      ]),
    };

    render(<RookPanel />);

    expect(await screen.findByText("Ready")).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
    const buildButton = screen.getByRole("button", { name: "Build" });
    expect(buildButton.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    await waitFor(() => expect(rookSetPermission).toHaveBeenCalledWith("plan"));
    expect(
      (await screen.findByRole("button", { name: "Plan" })).getAttribute("aria-pressed"),
    ).toBe("true");

    const deliverable = await screen.findByRole("button", { name: /Release notes draft/i });
    fireEvent.click(deliverable);
    expect(await screen.findByText(/Everything shipped\./)).toBeTruthy();
  });

  it("surfaces permission errors and an empty deliverable shelf honestly", async () => {
    (window as unknown as WindowWithBridge).selfimpulse = {
      rookStatus: vi.fn(async () => baseStatus),
      rookSetPermission: vi.fn(async () => {
        throw new Error("Permission mode change refused.");
      }),
      rookListDeliverables: vi.fn(async () => []),
    };

    render(<RookPanel />);
    expect(await screen.findByText(/No deliverables yet/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Yolo" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Permission mode change refused.",
    );
  });

  it("says so when the Rook bridge is missing or the status read fails", async () => {
    render(<RookPanel />);
    expect(await screen.findByText("This build does not expose the Rook bridge.")).toBeTruthy();
    cleanup();

    (window as unknown as WindowWithBridge).selfimpulse = {
      rookStatus: vi.fn(async () => {
        throw new Error("Rook kernel offline.");
      }),
      rookListDeliverables: vi.fn(async () => []),
    };
    render(<RookPanel />);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Rook kernel offline.");
  });
});
