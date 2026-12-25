import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AppAdaptersPanel } from "./app-adapters-panel";

type WindowWithBridge = { selfimpulse?: unknown };

afterEach(() => {
  cleanup();
  delete (window as unknown as WindowWithBridge).selfimpulse;
});

function reject(message: string): () => Promise<never> {
  return vi.fn(async () => {
    throw new Error(message);
  });
}

describe("AppAdaptersPanel list read failures", () => {
  it("shows a per-list error with retry instead of an empty list", async () => {
    (window as unknown as WindowWithBridge).selfimpulse = {
      appAdapters: {
        list: vi.fn(async () => []),
        history: reject("history store offline"),
        resources: { list: reject("draft store offline") },
        bundles: { list: reject("bundle store offline") },
        instances: { list: reject("instance store offline") },
        mcp: { list: reject("mcp registry offline") },
      },
    };

    render(<AppAdaptersPanel />);

    expect(await screen.findByText("history store offline")).toBeTruthy();
    expect(await screen.findByText("draft store offline")).toBeTruthy();
    expect(await screen.findByText("bundle store offline")).toBeTruthy();
    expect(await screen.findByText("instance store offline")).toBeTruthy();
    expect(await screen.findByText("mcp registry offline")).toBeTruthy();

    /* the failed reads never pose as honest empty lists */
    expect(screen.queryByText(/No context bundles yet/)).toBeNull();
    expect(screen.queryByText(/No MCP servers are configured/)).toBeNull();
    expect(screen.queryByText(/No operations executed yet/)).toBeNull();
    expect(screen.queryByText(/No open instances/)).toBeNull();
    expect(screen.getAllByRole("button", { name: "Retry" }).length).toBe(5);
  });

  it("recovers a list when its retry succeeds", async () => {
    const history = vi
      .fn()
      .mockRejectedValueOnce(new Error("history store offline"))
      .mockResolvedValueOnce([]);
    (window as unknown as WindowWithBridge).selfimpulse = {
      appAdapters: {
        list: vi.fn(async () => []),
        history,
        resources: { list: vi.fn(async () => []) },
        bundles: { list: vi.fn(async () => []) },
        instances: { list: vi.fn(async () => []) },
        mcp: { list: vi.fn(async () => []) },
      },
    };

    render(<AppAdaptersPanel />);
    expect(await screen.findByText("history store offline")).toBeTruthy();

    const alert = screen.getByText("history store offline").closest("[role='alert']");
    (alert?.querySelector("button") as HTMLButtonElement | null)?.click();

    expect(await screen.findByText(/No operations executed yet/)).toBeTruthy();
    expect(history).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("history store offline")).toBeNull();
  });
});
