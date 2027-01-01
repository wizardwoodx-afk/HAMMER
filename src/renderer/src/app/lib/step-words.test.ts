import { describe, expect, it } from "vitest";
import { shorten, stepWords } from "./step-words";

describe("stepWords", () => {
  it("names the file, not the tool", () => {
    const step = { tool: "read_file", title: "Read file", detail: "Read /home/me/Harlan/notes.md" };
    expect(stepWords({ ...step, status: "ok" })).toBe("Read notes.md");
    expect(stepWords({ ...step, status: "running" })).toBe("Reading notes.md");
  });
  it("puts a verb in front of a bare summary", () => {
    expect(stepWords({ tool: "web_search", title: "Web search", detail: "trains to Madurai", status: "ok" })).toBe("Looked up trains to Madurai");
    expect(stepWords({ tool: "web_fetch", title: "Fetch", detail: "https://www.example.com/a/b?c=1", status: "running" })).toBe("Opening example.com");
    expect(stepWords({ tool: "delegate_to_subagent", title: "Delegate", detail: "research: Find reviews", status: "running" })).toBe("Handing over: Find reviews");
  });
  it("keeps a failed step's subject and leaves the error for the page to show", () => {
    expect(stepWords({ tool: "read_file", title: "Read file", detail: "ENOENT: no such file", status: "error", args: { path: "/a/b/c.md" } })).toBe("Read file: c.md");
  });
  it("never shows raw arguments", () => {
    expect(stepWords({ tool: "goal_graph", title: "Goal graph", detail: '{"id":4}', status: "ok" })).toBe("Goal graph");
  });
  it("shortens Windows paths too", () => {
    expect(shorten("Write C:\\Users\\me\\report.docx")).toBe("Write report.docx");
  });
  it("keeps a written title as it is", () => {
    expect(stepWords({ tool: "write_file", title: "Wrote the plan", status: "ok" })).toBe("Wrote the plan");
  });
});
