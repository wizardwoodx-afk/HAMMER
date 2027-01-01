import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import OrganizationsModule from "./index";
import { useOrgStore } from "./org-store";

function installBridge(teammates: Record<string, unknown>[] = []) {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = {
    teammate: {
      create: vi.fn(async (input: Record<string, unknown>) => ({
        id: "cw_new",
        name: input.name,
        job: input.job,
        engineId: input.engineId,
        status: "ready",
        avatarFace: input.avatarFace,
        avatarHue: input.avatarHue,
      })),
      update: vi.fn(async () => ({})),
    },
    agentSystems: { status: async () => ({ teammates }) },
  };
}

beforeEach(() => {
  useOrgStore.setState({ organizations: [], members: [], tasks: [], approvals: [], journal: [] });
  installBridge();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("Organizations module", () => {
  it("shows the empty state and founds an organization by hand", async () => {
    render(<OrganizationsModule />);
    expect(screen.getByText("No organizations yet")).toBeTruthy();

    fireEvent.click(screen.getByText("Found your first organization"));
    fireEvent.change(screen.getByLabelText("Organization name"), { target: { value: "Acme Studio" } });
    fireEvent.change(screen.getByLabelText("Organization goal"), { target: { value: "Grow carefully" } });
    fireEvent.click(screen.getByText("Starter crew")); // second click: blank chart
    fireEvent.click(screen.getByText("Found the organization"));

    expect((await screen.findAllByText("Acme Studio")).length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Company chart" })).toBeTruthy();
    expect(screen.getByText("Organization orchestrator")).toBeTruthy();
    expect(screen.getByText(/No seats yet/)).toBeTruthy();
  });

  it("seats the starter chart and shows the CEO chair", async () => {
    render(<OrganizationsModule />);
    fireEvent.click(screen.getByText("Found your first organization"));
    fireEvent.change(screen.getByLabelText("Organization name"), { target: { value: "Beta" } });
    fireEvent.click(screen.getByText("Found the organization"));

    expect((await screen.findAllByText("Chief Executive")).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Executor/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/the CEO chair/).length).toBeGreaterThan(0);
  });

  it("binds a built agent into the chart from the registry", async () => {
    installBridge([
      { id: "cw_mine", name: "Vela", job: "Research Lead", engineId: "personal", status: "ready" },
    ]);
    const org = useOrgStore.getState().createOrganization({
      name: "Acme",
      goal: "Grow",
      templateId: "starter-crew",
    });
    void org;
    render(<OrganizationsModule />);

    const add = await screen.findByText("Add to chart");
    fireEvent.click(add);
    await waitFor(() => {
      expect(useOrgStore.getState().members.some((member) => member.teammateId === "cw_mine")).toBe(true);
    });
  });

  it("plans a run and waits for the board when a hire is needed", async () => {
    const org = useOrgStore.getState().createOrganization({
      name: "Gamma",
      goal: "Ship the launch",
      templateId: "starter-crew",
    });
    void org;
    render(<OrganizationsModule />);

    fireEvent.change(screen.getByLabelText("Run goal"), { target: { value: "write the launch post" } });
    fireEvent.click(screen.getByText("Plan the run"));

    await waitFor(() => {
      expect(useOrgStore.getState().tasks.length).toBe(1);
    });
    expect(screen.getByText(/hire first/)).toBeTruthy();
    expect(screen.getByText("Proposed hire")).toBeTruthy();
  });
});
