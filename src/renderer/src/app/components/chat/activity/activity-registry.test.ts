import { describe, expect, it } from "vitest";
import {
  ACTIVITY_META,
  activityPhaseLabels,
  humanizeToolName,
  isEditActivity,
  isFetchTool,
  isKnownActivity,
  normalizeToolName,
  resolveActivity,
} from "./activity-registry";

describe("activity registry", () => {
  it("normalizes every spelling to one key shape", () => {
    expect(normalizeToolName("web_search")).toBe("web.search");
    expect(normalizeToolName(" Web-Fetch ")).toBe("web.fetch");
    expect(normalizeToolName("mcp__fs__read_file")).toBe("mcp.fs.read.file");
    expect(normalizeToolName("...")).toBe("");
  });

  it("maps the shipped tools to their real phase, not planning", () => {
    expect(resolveActivity("web_fetch")).toBe("web-search");
    expect(resolveActivity("web_search")).toBe("web-search");
    expect(resolveActivity("read_file")).toBe("file-read");
    expect(resolveActivity("write_file")).toBe("file-write");
    expect(resolveActivity("edit_file")).toBe("code-edit");
    expect(resolveActivity("apply_changes")).toBe("code-edit");
    expect(resolveActivity("apply_code_patch")).toBe("code-edit");
    expect(resolveActivity("run_command")).toBe("terminal");
    expect(resolveActivity("subagent_spawn")).toBe("sub-agents");
    expect(resolveActivity("browser_open")).toBe("browser");
    expect(resolveActivity("proceeder_browser_open")).toBe("browser");
    expect(resolveActivity("ask_user")).toBe("question");
  });

  it("knows what it knows and names what it does not", () => {
    expect(isKnownActivity("web_fetch")).toBe(true);
    expect(isKnownActivity("mcp__weird__tool")).toBe(false);
    expect(humanizeToolName("mcp__fs__read_file")).toBe("Read file");
    expect(humanizeToolName("custom.thing")).toBe("Custom thing");
    expect(humanizeToolName("")).toBe("Tool");
  });

  it("speaks each phase in the present and the past", () => {
    expect(ACTIVITY_META.thinking.label).toBe("Thinking");
    expect(ACTIVITY_META.thinking.pastLabel).toBe("Thought");
    expect(activityPhaseLabels("web_search")).toEqual({
      live: "Searching the web",
      past: "Searched the web",
    });
    expect(activityPhaseLabels("web_fetch")).toEqual({
      live: "Fetching the page",
      past: "Fetched the page",
    });
    expect(activityPhaseLabels("webfetch")).toEqual({
      live: "Fetching the page",
      past: "Fetched the page",
    });
    expect(activityPhaseLabels("read_file")).toEqual({
      live: "Reading files",
      past: "Read file",
    });
    expect(activityPhaseLabels("run_command")).toEqual({
      live: "Running command",
      past: "Ran command",
    });
    expect(activityPhaseLabels("subagent_spawn")).toEqual({
      live: "Dispatching sub-agents",
      past: "Dispatched sub-agents",
    });
    expect(activityPhaseLabels("mcp__weird__tool")).toEqual({
      live: "Tool",
      past: "Tool",
    });
  });

  it("knows fetch tools and the kinds that change files", () => {
    expect(isFetchTool("web_fetch")).toBe(true);
    expect(isFetchTool("fetch")).toBe(true);
    expect(isFetchTool("web_search")).toBe(false);
    expect(isFetchTool("browser_open")).toBe(false);
    expect(isEditActivity("code-edit")).toBe(true);
    expect(isEditActivity("file-write")).toBe(true);
    expect(isEditActivity("file-read")).toBe(false);
  });
});
