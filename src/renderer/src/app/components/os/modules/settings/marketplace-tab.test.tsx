import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { MarketplaceAgentView } from "@shared/marketplaceAgents";
import { MarketplaceTab } from "./marketplace-tab";

/* Settings → Marketplace law: the tab reads the catalog through the guarded
   marketplaceAgents bridge, filters locally, and installs for real. A build
   without the bridge says so; a failed load offers a retry. */

const AGENTS: MarketplaceAgentView[] = [
  {
    id: "chief-of-staff",
    name: "Chief of Staff",
    title: "Coordinates the executive office",
    department: "Executive",
    description: "Keeps priorities, decisions, and follow-ups in one place.",
    tags: ["coordination", "planning"],
    playbooks: 6,
    kpis: 4,
    installed: false,
  },
  {
    id: "security-lead",
    name: "Security Lead",
    title: "Owns the security posture",
    department: "Security",
    description: "Tracks policies, keys, and audit findings.",
    tags: ["policy", "audit"],
    playbooks: 3,
    kpis: 5,
    installed: true,
  },
  {
    id: "revenue-analyst",
    name: "Revenue Analyst",
    title: "Reads the money",
    department: "Finance",
    description: "Models spend and pipeline.",
    tags: ["forecasting"],
    playbooks: 2,
    kpis: 3,
    installed: false,
  },
];

function setBridge(bridge: unknown): void {
  (window as unknown as { selfimpulse?: unknown }).selfimpulse = bridge;
}

function installCatalog(overrides: {
  list?: () => Promise<MarketplaceAgentView[]>;
  install?: (id: string) => Promise<{ agentId: string }>;
} = {}) {
  const list = vi.fn(overrides.list ?? (async () => AGENTS.map((agent) => ({ ...agent }))));
  const install = vi.fn(overrides.install ?? (async (id: string) => ({ agentId: id })));
  setBridge({ marketplaceAgents: { list, install } });
  return { list, install };
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("marketplace settings tab", () => {
  it("renders the catalog the bridge reports", async () => {
    installCatalog();
    render(<MarketplaceTab />);

    expect(await screen.findByText("Chief of Staff")).toBeTruthy();
    expect(screen.getByText("Security Lead")).toBeTruthy();
    expect(screen.getByText("Revenue Analyst")).toBeTruthy();
    expect(screen.getByText("Executive")).toBeTruthy();
    expect(screen.getByText("6 playbooks")).toBeTruthy();
    expect(screen.getByText("4 KPIs")).toBeTruthy();

    /* the already-installed role carries the badge and no install button */
    const installedCard = screen.getByText("Security Lead").closest("li") as HTMLElement;
    expect(within(installedCard).getByText("Installed")).toBeTruthy();
    expect(within(installedCard).queryByRole("button")).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Install / })).toHaveLength(2);
  });

  it("filters by name, title, department, and tag", async () => {
    installCatalog();
    render(<MarketplaceTab />);
    await screen.findByText("Chief of Staff");

    const search = screen.getByLabelText("Search ready-made agents");

    fireEvent.change(search, { target: { value: "chief" } });
    expect(screen.getByText("Chief of Staff")).toBeTruthy();
    expect(screen.queryByText("Security Lead")).toBeNull();

    fireEvent.change(search, { target: { value: "finance" } });
    expect(screen.getByText("Revenue Analyst")).toBeTruthy();
    expect(screen.queryByText("Chief of Staff")).toBeNull();

    fireEvent.change(search, { target: { value: "audit" } });
    expect(screen.getByText("Security Lead")).toBeTruthy();
    expect(screen.queryByText("Revenue Analyst")).toBeNull();

    fireEvent.change(search, { target: { value: "money" } });
    expect(screen.getByText("Revenue Analyst")).toBeTruthy();
    expect(screen.queryByText("Security Lead")).toBeNull();

    fireEvent.change(search, { target: { value: "no-such-role" } });
    expect(screen.getByText("No agents match")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all agents" }));
    expect(screen.getByText("Chief of Staff")).toBeTruthy();
  });

  it("installs through the bridge, holds an in-flight state, then flips the badge", async () => {
    let finishInstall: ((value: { agentId: string }) => void) | undefined;
    const { install } = installCatalog({
      install: () =>
        new Promise<{ agentId: string }>((resolve) => {
          finishInstall = resolve;
        }),
    });
    render(<MarketplaceTab />);
    await screen.findByText("Chief of Staff");

    const card = screen.getByText("Chief of Staff").closest("li") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: "Install Chief of Staff" }));

    expect(install).toHaveBeenCalledWith("chief-of-staff");
    const pending = within(card).getByRole("button", { name: "Install Chief of Staff" });
    await waitFor(() => expect(pending.textContent).toContain("Installing"));
    expect((pending as HTMLButtonElement).disabled).toBe(true);

    finishInstall?.({ agentId: "chief-of-staff" });

    await waitFor(() => expect(within(card).getByText("Installed")).toBeTruthy());
    expect(within(card).queryByRole("button")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Chief of Staff installed");
  });

  it("keeps the install button and says why when an install fails", async () => {
    installCatalog({
      install: async () => {
        throw new Error("the roster refused the change");
      },
    });
    render(<MarketplaceTab />);
    await screen.findByText("Chief of Staff");

    const card = screen.getByText("Chief of Staff").closest("li") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: "Install Chief of Staff" }));

    expect(await within(card).findByText("the roster refused the change")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Install Chief of Staff" })).toBeTruthy();
    expect(within(card).queryByText("Installed")).toBeNull();
  });

  it("shows the error state and retries the load", async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(new Error("catalog offline"))
      .mockResolvedValueOnce(AGENTS);
    setBridge({ marketplaceAgents: { list, install: vi.fn() } });

    render(<MarketplaceTab />);
    expect(await screen.findByText(/catalog offline/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Chief of Staff")).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("says the marketplace is unavailable when the bridge is missing", async () => {
    render(<MarketplaceTab />);
    expect(await screen.findByText(/isn't available in this build/)).toBeTruthy();
    expect(screen.queryByLabelText("Search ready-made agents")).toBeNull();
  });

  it("distinguishes an empty catalog from no matches", async () => {
    installCatalog({ list: async () => [] });
    render(<MarketplaceTab />);
    expect(await screen.findByText("No ready-made agents yet")).toBeTruthy();
    expect(screen.queryByText("No agents match")).toBeNull();
    expect(screen.queryByLabelText("Search ready-made agents")).toBeNull();
  });

  it("states the department once: a tag that repeats it is dropped", async () => {
    installCatalog({
      list: async () => [
        {
          ...AGENTS[2],
          department: "Finance",
          tags: ["finance", "forecasting"],
        },
      ],
    });
    render(<MarketplaceTab />);
    const card = (await screen.findByText("Revenue Analyst")).closest("li") as HTMLElement;
    /* the chip says Finance; the tag line keeps only what it adds */
    expect(within(card).getAllByText(/finance/i)).toHaveLength(1);
    expect(within(card).getByText("forecasting")).toBeTruthy();
  });
});
