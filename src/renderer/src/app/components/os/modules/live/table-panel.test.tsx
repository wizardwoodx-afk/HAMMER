import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TableState } from "@shared/types";
import { TablePanel } from "./table-panel";

type WindowWithBridge = { selfimpulse?: unknown };

const EMPTY: TableState = {
  role: "idle",
  code: null,
  address: null,
  port: null,
  peers: [],
  goal: null,
  proposals: [],
  ledger: [],
  connected: false,
  startedAt: null,
};

const joinedAt = "2026-01-01T10:00:00.000Z";

const HOST: TableState = {
  ...EMPTY,
  role: "host",
  seat: "a",
  code: "ABC234",
  address: "192.168.1.5",
  port: 47787,
  connected: true,
  startedAt: joinedAt,
  peers: [
    { seat: "a", name: "Desk A", device: "Host Desktop", online: true, joinedAt },
    { seat: "b", name: "Desk B", device: "Guest Desktop", online: true, joinedAt },
  ],
  goal: {
    title: "Ship the release notes",
    detail: "One draft from each desk.",
    due: "Friday",
    setBy: "a",
    updatedAt: joinedAt,
  },
  proposals: [],
  ledger: [{ id: "l1", actor: "a", text: "Opened the table.", status: "shared", at: joinedAt }],
};

const pendingProposal = {
  id: "proposal_1",
  title: "Publish the notes together",
  summary: "Both desks post the same summary.",
  proposedBy: "b" as const,
  keys: {},
  seats: ["a", "b"] as const,
  status: "pending" as const,
  createdAt: joinedAt,
};

afterEach(() => {
  cleanup();
  delete (window as unknown as WindowWithBridge).selfimpulse;
});

describe("TablePanel", () => {
  it("hosts a table from the idle state and leaves it again", async () => {
    const tableHost = vi.fn(async () => HOST);
    const tableLeave = vi.fn(async () => EMPTY);
    const tableGetState = vi.fn(async () => EMPTY);
    (window as unknown as WindowWithBridge).selfimpulse = {
      tableGetState,
      tableHost,
      tableLeave,
    };

    render(<TablePanel />);
    expect(await screen.findByText("Open a table")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Your name at the table"), { target: { value: "Desk A" } });
    fireEvent.click(screen.getByRole("button", { name: "Open a table" }));

    expect(await screen.findByText("Host · Seat A")).toBeTruthy();
    expect(screen.getByText("ABC234")).toBeTruthy();
    expect(screen.getByText("Ship the release notes")).toBeTruthy();
    expect(screen.getByText("Opened the table.")).toBeTruthy();
    expect(tableHost).toHaveBeenCalledWith({ name: "Desk A" });

    fireEvent.click(screen.getByRole("button", { name: "Leave table" }));
    expect(await screen.findByRole("button", { name: "Join with a code" })).toBeTruthy();
    expect(tableLeave).toHaveBeenCalled();
  });

  it("joins a table with a normalised code and optional host address", async () => {
    const guest: TableState = {
      ...HOST,
      role: "guest",
      seat: "b",
      code: "ABC234",
    };
    const tableJoin = vi.fn(async () => guest);
    (window as unknown as WindowWithBridge).selfimpulse = {
      tableGetState: vi.fn(async () => EMPTY),
      tableJoin,
    };

    render(<TablePanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Join with a code" }));
    fireEvent.change(screen.getByLabelText("Table code"), { target: { value: " abc234 " } });
    fireEvent.change(screen.getByLabelText("Your name at the table"), { target: { value: "Desk B" } });
    fireEvent.change(screen.getByLabelText("Host address (optional)"), {
      target: { value: "192.168.1.5:47787" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Join the table" }));

    await waitFor(() =>
      expect(tableJoin).toHaveBeenCalledWith({
        code: "ABC234",
        name: "Desk B",
        address: "192.168.1.5:47787",
      }),
    );
    expect(await screen.findByText("Guest · Seat B")).toBeTruthy();
  });

  it("walks a proposal through turn key, publish and mark done", async () => {
    const pending: TableState = { ...HOST, proposals: [pendingProposal as never] };
    const approved: TableState = {
      ...HOST,
      proposals: [{ ...pendingProposal, status: "approved", keys: { a: true, b: true } } as never],
    };
    const published: TableState = {
      ...HOST,
      proposals: [
        {
          ...pendingProposal,
          status: "published",
          keys: { a: true, b: true },
          done: { a: false, b: false },
        } as never,
      ],
    };
    const tableTurnKey = vi.fn(async () => approved);
    const tablePublish = vi.fn(async () => published);
    const tableMarkDone = vi.fn(async () => ({
      ...published,
      proposals: [{ ...published.proposals[0]!, done: { a: true, b: false } }],
    }));
    (window as unknown as WindowWithBridge).selfimpulse = {
      tableGetState: vi.fn(async () => pending),
      tableTurnKey,
      tablePublish,
      tableMarkDone,
    };

    render(<TablePanel />);
    fireEvent.click(await screen.findByRole("button", { name: /Turn your key/i }));
    await waitFor(() => expect(tableTurnKey).toHaveBeenCalledWith("proposal_1"));

    fireEvent.click(await screen.findByRole("button", { name: /Publish and start work/i }));
    await waitFor(() => expect(tablePublish).toHaveBeenCalledWith("proposal_1"));

    fireEvent.click(await screen.findByRole("button", { name: /Mark my side done/i }));
    await waitFor(() => expect(tableMarkDone).toHaveBeenCalledWith("proposal_1"));
    expect(await screen.findByText("Your side is done.")).toBeTruthy();
  });

  it("reports a missing bridge and a refused action honestly", async () => {
    render(<TablePanel />);
    expect(await screen.findByText("This build does not expose the table bridge.")).toBeTruthy();
    cleanup();

    (window as unknown as WindowWithBridge).selfimpulse = {
      tableGetState: vi.fn(async () => EMPTY),
      tableHost: vi.fn(async () => {
        throw new Error("Could not open a table on this machine: port busy");
      }),
    };
    render(<TablePanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Open a table" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Could not open a table on this machine: port busy",
    );
  });
});
