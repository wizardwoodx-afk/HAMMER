import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  MemoryConflictsSurface,
  MemoryGraphSurface,
  MemoryLedgerSurface,
} from "./memory-intel-surfaces";

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

function install(channels: Record<string, (payload?: unknown) => Promise<unknown>>) {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = { sovereign: channels };
}

describe("memory intelligence surfaces", () => {
  it("lists entity nodes from the graph channel, grouped by kind", async () => {
    install({
      "memory.graph": async () => ({
        nodes: [
          { id: "ent_1", kind: "person", name: "Ada", attrs: {}, firstSeenAt: "2026-01-01T00:00:00.000Z" },
          { id: "ent_2", kind: "project", name: "Mercury", attrs: {}, firstSeenAt: "2026-01-02T00:00:00.000Z" },
          { id: "ent_3", kind: "person", name: "Grace", attrs: {}, firstSeenAt: "2026-01-03T00:00:00.000Z" },
        ],
      }),
    });
    render(<MemoryGraphSurface />);
    expect(await screen.findByText("Ada")).toBeTruthy();
    expect(screen.getByText("Grace")).toBeTruthy();
    expect(screen.getByText("Mercury")).toBeTruthy();
    expect(screen.getByText("person")).toBeTruthy();
    expect(screen.getByText("project")).toBeTruthy();
  });

  it("shows an honest empty graph instead of invented entities", async () => {
    install({ "memory.graph": async () => ({ nodes: [] }) });
    render(<MemoryGraphSurface />);
    expect(await screen.findByText(/The graph has no entities yet/)).toBeTruthy();
  });

  it("lists recorded facts and notes in the write ledger", async () => {
    install({
      "memory.facts": async () => ({
        facts: [
          {
            fact: {
              id: "fct_1",
              key: "prefers.concise",
              value: true,
              source: "user",
              confidence: 0.9,
              verifiedAt: "2026-01-01T00:00:00.000Z",
              supersededBy: null,
            },
            conflicted: true,
          },
        ],
      }),
      "memory.notes": async () => ({
        notes: [
          {
            id: "nte_1",
            title: "Storage decision",
            excerpt: "CoW workspace",
            tokens: 12,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            tags: [],
          },
        ],
      }),
    });
    render(<MemoryLedgerSurface />);
    expect(await screen.findByText("prefers.concise")).toBeTruthy();
    expect(screen.getByText("conflicted")).toBeTruthy();
    expect(screen.getByText("90%")).toBeTruthy();
    expect(await screen.findByText("Storage decision")).toBeTruthy();
  });

  it("reports the conflicted-key count from the layer stats", async () => {
    install({
      "memory.layers": async () => ({
        stats: {
          layers: { facts: 4, notes: 2 },
          facts: { rows: 6, heads: 4, conflictedKeys: 2 },
        },
      }),
    });
    render(<MemoryConflictsSurface />);
    expect(await screen.findByText(/2 fact keys hold/)).toBeTruthy();
  });

  it("surfaces a refused channel as its plain message", async () => {
    install({
      "memory.graph": async () => {
        throw new Error("the memory store is locked");
      },
    });
    render(<MemoryGraphSurface />);
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "the memory store is locked",
    );
  });
});
