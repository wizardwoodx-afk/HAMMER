import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { HomePresenceStrip } from "./presence-strip";

/* Round ten — the home presence strip: who exists, what they do, spoken
   status (never colour alone), each a door into that agent. Zero agents is
   one invitation, not a void; no bridge renders nothing rather than guessing. */

function installBridge(teammates: Record<string, unknown>[] = []) {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = {
    agentSystems: { status: async () => ({ teammates }) },
  };
}

beforeEach(() => {
  useSelfImpulse.setState({ activeAgentId: null });
  installBridge();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  vi.restoreAllMocks();
});

describe("HomePresenceStrip", () => {
  it("stays silent when the registry bridge is absent", async () => {
    delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
    render(createElement(HomePresenceStrip));
    await waitFor(() => expect(useSelfImpulse.getState().activeAgentId).toBeNull());
    expect(screen.queryByText(/Make your first agent/)).toBeNull();
  });

  it("invites the first agent when the roster is empty", async () => {
    render(createElement(HomePresenceStrip));
    const invite = await screen.findByRole("button", { name: /Make your first agent/i });
    fireEvent.click(invite);
    await waitFor(() => expect(useSelfImpulse.getState().activeModule).toBe("agents"));
  });

  it("lists agents with spoken status and opens one on click", async () => {
    installBridge([
      { id: "ag-vela", name: "Vela", job: "Research Lead", status: "working", engineId: "personal" },
      { id: "ag-tomas", name: "Tomas", job: "Support Specialist", status: "ready", engineId: "personal" },
    ]);
    render(createElement(HomePresenceStrip));
    expect(await screen.findByText("Vela")).toBeTruthy();
    expect(screen.getByText("working")).toBeTruthy();
    expect(screen.getByText("resting")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Vela, Research Lead, working/i }));
    await waitFor(() => {
      expect(useSelfImpulse.getState().activeAgentId).toBe("ag-vela");
      expect(useSelfImpulse.getState().activeModule).toBe("agents");
    });
  });
});
