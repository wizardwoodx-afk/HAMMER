import { describe, expect, it } from "vitest";
import {
  durationFromStamps,
  formatToolCounter,
  formatToolDuration,
  isMeaninglessSummary,
  summarizeToolArgs,
  toolCallInput,
} from "./tool-call-facts";

describe("isMeaninglessSummary", () => {
  it("treats empty containers and empty text as nothing to show", () => {
    for (const value of ["", "   ", "{}", "[]", "null", "undefined", undefined, null]) {
      expect(isMeaninglessSummary(value), String(value)).toBe(true);
    }
  });

  it("keeps real summaries", () => {
    for (const value of ["{} plus words", "scout: scan the workspace", '{"a":1}']) {
      expect(isMeaninglessSummary(value), value).toBe(false);
    }
  });
});

describe("summarizeToolArgs", () => {
  it("names a sub-agent spawn from its slot and mandate", () => {
    const summary = summarizeToolArgs("subagent_spawn", {
      slotName: "scout",
      role: "researcher",
      mandate: { objective: "Scan workspace files and report structure." },
    });
    expect(summary).toBe("scout: Scan workspace files and report structure.");
  });

  it("counts a crew spawn and names its tasks", () => {
    const summary = summarizeToolArgs("subagent_spawn", {
      tasks: [
        { slotName: "scout", mandate: { objective: "List the workspace." } },
        { slotName: "tester", mandate: { objective: "Run the suite." } },
        { slotName: "writer", mandate: { objective: "Draft the report." } },
      ],
    });
    expect(summary).toBe(
      "3 sub-agents · scout: List the workspace. · tester: Run the suite. · writer: Draft the report.",
    );
  });

  it("reads a single-task crew as one sub-agent", () => {
    expect(summarizeToolArgs("subagent_spawn", { tasks: ["scout the repo"] })).toBe(
      "1 sub-agent · scout the repo",
    );
  });

  it("parses arguments that arrive as a JSON string", () => {
    expect(
      summarizeToolArgs("subagent_spawn", '{"slotName":"analyst","mandate":{"objective":"Review configs."}}'),
    ).toBe("analyst: Review configs.");
  });

  it("falls back to readable generic arguments", () => {
    expect(summarizeToolArgs("read_file", { path: "src/main.ts", offset: 10 })).toBe(
      "path: src/main.ts · offset: 10",
    );
  });

  it("returns nothing for empty or unreadable arguments instead of '{}'", () => {
    expect(summarizeToolArgs("subagent_spawn", {})).toBe("");
    expect(summarizeToolArgs("subagent_spawn", { mandate: {} })).toBe("");
    expect(summarizeToolArgs("subagent_spawn", null)).toBe("");
    expect(summarizeToolArgs("subagent_spawn", "{}")).toBe("");
    expect(summarizeToolArgs("subagent_spawn", { nested: {} })).toBe("");
  });
});

describe("toolCallInput", () => {
  it("prefers the first meaningful candidate and never shows '{}'", () => {
    expect(toolCallInput("{}", "scout: scan")).toBe("scout: scan");
    expect(toolCallInput(undefined, "{}", "  ")).toBe("");
    expect(toolCallInput("scout: scan", "later")).toBe("scout: scan");
  });
});

describe("formatToolCounter", () => {
  it("counts only real multi-call turns", () => {
    expect(formatToolCounter(1, 1)).toBe("");
    expect(formatToolCounter(1, undefined)).toBe("");
    expect(formatToolCounter(0, 4)).toBe("");
    expect(formatToolCounter(2, 5)).toBe("02/05");
    expect(formatToolCounter(1, 12)).toBe("01/12");
  });
});

describe("formatToolDuration", () => {
  it("omits an unknown or zero span instead of printing '0ms'", () => {
    expect(formatToolDuration(0)).toBe("");
    expect(formatToolDuration(undefined)).toBe("");
    expect(formatToolDuration(null)).toBe("");
    expect(formatToolDuration(Number.NaN)).toBe("");
  });

  it("formats a measured span", () => {
    expect(formatToolDuration(220)).toBe("220ms");
    expect(formatToolDuration(6_400)).toBe("6.4s");
    expect(formatToolDuration(22_000)).toBe("22s");
    expect(formatToolDuration(90_000)).toBe("2m");
  });
});

describe("durationFromStamps", () => {
  it("measures only two readable stamps", () => {
    expect(
      durationFromStamps("2026-12-22T13:00:33.318Z", "2026-12-22T13:00:39.704Z"),
    ).toBe(6_386);
    expect(durationFromStamps("2026-12-22T13:00:33.318Z", undefined)).toBeUndefined();
    expect(durationFromStamps("not a date", "2026-12-22T13:00:39.704Z")).toBeUndefined();
    expect(
      durationFromStamps("2026-12-22T13:00:39.704Z", "2026-12-22T13:00:33.318Z"),
    ).toBeUndefined();
  });
});
