// Command parser tests — grammar, prefixes, task intent, and rate windows.
// Pure: no host ports, sockets, or engine runtime are involved.

import { describe, expect, it } from "vitest";
import {
  BURST_MAX,
  BURST_WINDOW_MS,
  CHANNEL_COMMANDS,
  DEFAULT_COMMAND_PREFIX,
  FixedWindowCounter,
  RATE_MAX_PER_WINDOW,
  RATE_WINDOW_MS,
  detectTaskIntent,
  isKnownCommand,
  parseChannelCommand,
  taskText,
} from "./commandParser";

describe("parseChannelCommand — valid commands", () => {
  it.each([
    ["/cowork status", "status", []],
    ["/cowork tasks", "tasks", []],
    ["/cowork approve apr_0007", "approve", ["apr_0007"]],
    ["/cowork deny apr_0007", "deny", ["apr_0007"]],
    ["/cowork help", "help", []],
    ["/cowork ping", "ping", []],
  ])("parses %s", (input, name, args) => {
    expect(parseChannelCommand(input)).toEqual({
      matched: true,
      command: { name, args, raw: input },
    });
  });

  it("recognizes exactly the declared command table", () => {
    expect(CHANNEL_COMMANDS).toEqual(["status", "tasks", "approve", "deny", "help", "ping"]);
    for (const name of CHANNEL_COMMANDS) expect(isKnownCommand(name)).toBe(true);
  });
});

describe("parseChannelCommand — unknown commands", () => {
  it.each(["frobnicate", "STATUSX", "approveall", "task"])("keeps %s as an unknown match", (name) => {
    const parsed = parseChannelCommand(`/cowork ${name} now`);
    expect(parsed.matched).toBe(true);
    expect(parsed.command?.name).toBe(name.toLowerCase());
    expect(parsed.command?.args).toEqual(["now"]);
    expect(isKnownCommand(name)).toBe(false);
  });

  it("treats a bare prefix as help", () => {
    expect(parseChannelCommand("/cowork").command?.name).toBe("help");
    expect(parseChannelCommand("   /cowork   ").command?.args).toEqual([]);
  });
});

describe("parseChannelCommand — prefix variants", () => {
  it.each([
    ["/COWORK STATUS", "status", []],
    ["/cowork@MyBot ping", "ping", []],
    ["  /cowork   tasks  ", "tasks", []],
    ["/cowork approve   apr_1   now", "approve", ["apr_1", "now"]],
    ["/CoWoRk@bot help", "help", []],
  ])("normalizes %s", (input, name, args) => {
    const parsed = parseChannelCommand(input);
    expect(parsed.matched).toBe(true);
    expect(parsed.command?.name).toBe(name);
    expect(parsed.command?.args).toEqual(args);
  });

  it("honors a custom prefix", () => {
    const parsed = parseChannelCommand("/team status", "/team");
    expect(parsed.command?.name).toBe("status");
    expect(parseChannelCommand("/cowork status", "/team").matched).toBe(false);
  });

  it.each(["hello /cowork status", "", "   ", "/cow", "/co-work status", "cowork status"])(
    "does not match %j",
    (input) => {
      expect(parseChannelCommand(input).matched).toBe(false);
    },
  );
});

describe("parseChannelCommand — UTF-8 and garbage input", () => {
  it.each([
    "\uFFFD\uFFFD\uFFFD",
    "\uD800 lone surrogate",
    "\u0000\u0001 control",
    "你好世界",
    "💬 status",
    "/cowork 💬 你好",
    "a".repeat(5000),
  ])("does not throw on %j", (input) => {
    const parsed = parseChannelCommand(input);
    expect(typeof parsed.matched).toBe("boolean");
    if (parsed.matched) expect(typeof parsed.command?.name).toBe("string");
  });

  it("lowercases non-ASCII command names without corrupting them", () => {
    const parsed = parseChannelCommand("/cowork ÜBER");
    expect(parsed.command?.name).toBe("über");
  });
});

describe("task intent", () => {
  it.each([
    ["task: clean the garage", true],
    ["task — refactor the docs", true],
    ["please start a task to refactor the docs", true],
    ["launch a new task that summarizes the meeting", true],
    ["kick off a task for the migration", true],
    ["what is the weather in Berlin?", false],
    ["this is a status update", false],
  ])("detects %j as %s", (input, expected) => {
    expect(detectTaskIntent(input)).toBe(expected);
  });

  it.each([
    ["task: clean the garage", "clean the garage"],
    ["task: to clean the garage", "clean the garage"],
    ["start a task to refactor the docs", "refactor the docs"],
    ["just chatting", "just chatting"],
  ])("extracts %j into %j", (input, expected) => {
    expect(taskText(input)).toBe(expected);
  });
});

describe("rate windows", () => {
  it("exports the window constants", () => {
    expect([RATE_WINDOW_MS, RATE_MAX_PER_WINDOW]).toEqual([60_000, 10]);
    expect([BURST_WINDOW_MS, BURST_MAX]).toEqual([3_000, 3]);
    expect(DEFAULT_COMMAND_PREFIX).toBe("/cowork");
  });

  it("allows up to the maximum hits inside one window", () => {
    const counter = new FixedWindowCounter(BURST_WINDOW_MS, BURST_MAX, () => 0);
    expect(counter.hit(1_000)).toBe(true);
    expect(counter.hit(1_100)).toBe(true);
    expect(counter.hit(1_200)).toBe(true);
    expect(counter.hit(1_300)).toBe(false);
    expect(counter.hit(1_400)).toBe(false);
  });

  it("starts a fresh bucket when the window rolls over", () => {
    const counter = new FixedWindowCounter(BURST_WINDOW_MS, BURST_MAX, () => 0);
    expect(counter.hit(1_000)).toBe(true);
    expect(counter.hit(1_100)).toBe(true);
    expect(counter.hit(1_200)).toBe(true);
    expect(counter.hit(1_300)).toBe(false);
    expect(counter.hit(4_300)).toBe(true);
    expect(counter.hit(4_400)).toBe(true);
  });

  it("supports reset and tracks counters independently", () => {
    const a = new FixedWindowCounter(RATE_WINDOW_MS, RATE_MAX_PER_WINDOW, () => 0);
    const b = new FixedWindowCounter(RATE_WINDOW_MS, RATE_MAX_PER_WINDOW, () => 0);
    for (let i = 0; i < RATE_MAX_PER_WINDOW; i++) expect(a.hit(500)).toBe(true);
    expect(a.hit(600)).toBe(false);
    expect(b.hit(500)).toBe(true);
    a.reset();
    expect(a.hit(600)).toBe(true);
  });

  it("rejects invalid configuration", () => {
    expect(() => new FixedWindowCounter(0, 1)).toThrow();
    expect(() => new FixedWindowCounter(1_000, 0)).toThrow();
  });
});
