import { describe, expect, it } from "vitest";
import {
  briefFromInstructions,
  buildResearchPrompt,
  composeInstructions,
  extractSources,
  framingForChat,
  lastAssistantText,
  newKnowledgeItem,
} from "./agent-knowledge";

const file = newKnowledgeItem("file", "price-list.xlsx", "C:\\shop\\price-list.xlsx");
const link = newKnowledgeItem("link", "https://example.com/guide", "https://example.com/guide");
const note = newKnowledgeItem("note", "Delivery rule", "Never promise Fridays.");

describe("composeInstructions", () => {
  it("joins the brief and its attachments, and reads the brief back out", () => {
    const composed = composeInstructions("Keeps stock honest.", [file, link, note]);
    expect(composed).toContain("Keeps stock honest.");
    expect(composed).toContain("- File: price-list.xlsx (C:\\shop\\price-list.xlsx)");
    expect(composed).toContain("- Link: https://example.com/guide");
    expect(composed).toContain("- Note: Delivery rule (Never promise Fridays.)");
    expect(composed).toContain("if one cannot be opened, say so instead of guessing");
    expect(briefFromInstructions(composed)).toBe("Keeps stock honest.");
  });

  it("is empty with neither brief nor attachments, and bounded", () => {
    expect(composeInstructions("  ", [])).toBe("");
    expect(composeInstructions("x".repeat(20000), []).length).toBe(12000);
  });

  it("reads a bare brief back unchanged", () => {
    expect(briefFromInstructions("Just the brief.")).toBe("Just the brief.");
    expect(briefFromInstructions(undefined)).toBe("");
  });
});

describe("framingForChat", () => {
  it("rides only when knowledge exists", () => {
    expect(framingForChat("Mira", undefined, "hi")).toBe("hi");
    expect(framingForChat("Mira", { brief: "", items: [], sources: [] }, "hi")).toBe("hi");
    const framed = framingForChat("Mira", { brief: "Be terse.", items: [file], sources: [] }, "hi");
    expect(framed).toContain("Standing brief for Mira");
    expect(framed.endsWith("---\nhi")).toBe(true);
  });
});

describe("extractSources", () => {
  it("collects distinct URLs in order, punctuation trimmed", () => {
    expect(
      extractSources("See https://a.example/x, and (https://b.example/y). Again https://a.example/x."),
    ).toEqual(["https://a.example/x", "https://b.example/y"]);
    expect(extractSources("no links here")).toEqual([]);
  });
});

describe("buildResearchPrompt", () => {
  it("caps the digging, demands quoted evidence, and fixes the headings", () => {
    const prompt = buildResearchPrompt({
      agentName: "Mira",
      job: "Office manager",
      description: "Runs the shop office.",
      audience: "Shop owners",
      mainJobs: "Stock and suppliers",
      avoid: "Promising dates",
      depth: "quick",
    });
    expect(prompt).toContain("for an agent called Mira");
    expect(prompt).toContain("check about 6 sources");
    expect(prompt).toContain("quote the exact supporting line");
    expect(prompt).toContain('"Not verified"');
    expect(prompt).toContain("## Purpose");
    expect(prompt).toContain("## Sources");
    expect(prompt).toContain("It must never: Promising dates");
  });

  it("deep is broader but still capped", () => {
    const prompt = buildResearchPrompt({
      agentName: "",
      job: "Analyst",
      audience: "",
      mainJobs: "",
      avoid: "",
      depth: "deep",
    });
    expect(prompt).toContain("check about 12 sources");
    expect(prompt).toContain("the cap still stands");
  });
});

describe("lastAssistantText", () => {
  it("finds the last assistant text in string or parts form", () => {
    expect(
      lastAssistantText({
        messages: [
          { role: "user", content: "q" },
          { role: "assistant", content: "first" },
          { role: "assistant", content: [{ type: "text", text: "sec" }, { type: "text", text: "ond" }] },
        ],
      }),
    ).toBe("second");
    expect(lastAssistantText({ messages: [{ role: "user", content: "q" }] })).toBe("");
    expect(lastAssistantText(null)).toBe("");
    expect(lastAssistantText({})).toBe("");
  });
});
