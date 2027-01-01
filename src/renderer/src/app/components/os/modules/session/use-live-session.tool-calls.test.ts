import { describe, expect, it } from "vitest";
import type { ChatMessage, StepRecord } from "@shared/types";
import {
  mergeToolCalls,
  toolCallsFromMessage,
  type LiveToolCall,
} from "./use-live-session";

function message(toolCalls: ChatMessage["toolCalls"]): ChatMessage {
  return {
    id: "msg-1",
    role: "assistant",
    content: "",
    createdAt: "2026-12-22T13:00:00.000Z",
    toolCalls,
  };
}

function step(partial: Partial<StepRecord> = {}): StepRecord {
  return {
    id: "step-1",
    tool: "subagent_spawn",
    title: "Spawn a sub-agent",
    status: "ok",
    messageId: "msg-1",
    callId: "call-1",
    startedAt: "2026-12-22T13:00:33.318Z",
    endedAt: "2026-12-22T13:00:39.704Z",
    ...partial,
  };
}

describe("toolCallsFromMessage", () => {
  it("summarizes a crew spawn's real arguments when no step was recorded", () => {
    const calls = toolCallsFromMessage(
      message([
        {
          id: "call-1",
          name: "subagent_spawn",
          arguments: {
            tasks: [
              { slotName: "scout", mandate: { objective: "List the workspace." } },
              { slotName: "tester", mandate: { objective: "Run the suite." } },
              { slotName: "writer", mandate: { objective: "Draft the report." } },
            ],
          },
        },
      ]),
      [],
      false,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.input).toBe(
      "3 sub-agents · scout: List the workspace. · tester: Run the suite. · writer: Draft the report.",
    );
    /* no step → no measured span; never a hardcoded 0 */
    expect(calls[0]!.durationMs).toBeUndefined();
  });

  it("keeps empty arguments empty instead of rendering '{}'", () => {
    const calls = toolCallsFromMessage(
      message([{ id: "call-1", name: "subagent_spawn", arguments: {} }]),
      [],
      false,
    );
    expect(calls[0]!.input).toBe("");
  });

  it("reads the real duration and start from the step's own stamps", () => {
    const calls = toolCallsFromMessage(
      message([{ id: "call-1", name: "subagent_spawn", arguments: { slotName: "scout" } }]),
      [step({ detail: "scout: scan the workspace" })],
      true,
    );
    expect(calls[0]!.input).toBe("scout: scan the workspace");
    expect(calls[0]!.durationMs).toBe(6_386);
    expect(calls[0]!.startedAtMs).toBe(Date.parse("2026-12-22T13:00:33.318Z"));
  });
});

describe("mergeToolCalls", () => {
  function live(partial: Partial<LiveToolCall>): LiveToolCall {
    return {
      id: "call-1",
      tool: "subagent_spawn",
      input: "",
      output: "",
      status: "running",
      ...partial,
    };
  }

  it("never lets a snapshot's '{}' hide a real summary or a measured span", () => {
    const merged = mergeToolCalls(
      [live({ input: "scout: scan", durationMs: 22_000, startedAtMs: 1_000 })],
      [live({ input: "{}", durationMs: 0, status: "done", output: "spawned" })],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]!.input).toBe("scout: scan");
    expect(merged[0]!.durationMs).toBe(22_000);
    expect(merged[0]!.startedAtMs).toBe(1_000);
    expect(merged[0]!.status).toBe("done");
  });
});
