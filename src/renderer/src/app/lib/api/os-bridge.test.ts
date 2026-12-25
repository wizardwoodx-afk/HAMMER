import { afterEach, describe, expect, it } from "vitest";
import type { Task } from "@shared/types";
import { loadBackendDomains, taskToSessionDetail } from "./os-bridge";

/* The boot read is the shell's first paint: a rejected domain must be
   reported as UNKNOWN (error state), never folded into an empty list. */

afterEach(() => {
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

function stub(api: Record<string, unknown>): void {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = api;
}

describe("loadBackendDomains", () => {
  it("reports a rejected domain instead of claiming it is empty", async () => {
    stub({
      listMemories: async () => {
        throw new Error("memory store locked");
      },
      listSkills: async () => [],
    });

    const result = await loadBackendDomains();

    expect(result.domainErrors?.memory).toContain("memory store locked");
    expect(result.memoryDocs).toBeUndefined();
    expect(result.skills).toEqual([]);
    expect(result.domainErrors?.skills).toBeUndefined();
  });

  it("keeps a fulfilled empty read as an empty list, not an error", async () => {
    stub({ listMemories: async () => [] });

    const result = await loadBackendDomains();

    expect(result.memoryDocs).toEqual([]);
    expect(result.domainErrors).toBeUndefined();
  });

  it("reports a signed-in work account's failed mail read as an inbox error", async () => {
    stub({
      backend: {
        workStatus: async () => ({ connected: true }),
        workMail: async () => {
          throw new Error("mail bridge offline");
        },
        workFiles: async () => [],
      },
    });

    const result = await loadBackendDomains();

    expect(result.domainErrors?.inbox).toContain("mail bridge offline");
    expect(result.messages).toBeUndefined();
    /* the file read still answered: drive is not marked failed */
    expect(result.domainErrors?.drive).toBeUndefined();
  });
});

describe("taskToSessionDetail", () => {
  it("puts what a tool returned inside its call, never in the chat as a message", () => {
    const at = "2026-01-01T10:00:00.000Z";
    const detail = taskToSessionDetail({
      id: "t1", title: "Plan", objective: "Plan", status: "done", createdAt: at, updatedAt: at,
      messages: [
        { id: "m1", role: "user", content: "Plan it", createdAt: at },
        { id: "m2", role: "assistant", content: "Done", createdAt: at, toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
        { id: "m3", role: "tool", toolCallId: "c1", content: "File: notes.md", createdAt: at },
      ],
    } as unknown as Task);
    expect(detail.turns.map((turn) => turn.role)).toEqual(["user", "agent"]);
    expect(detail.turns[1]!.toolCalls![0]!.output).toBe("File: notes.md");
  });
});
