import { describe, expect, it } from "vitest";
import { firstSentence, peopleFirst } from "./mention-words";

describe("what the @ list says", () => {
  it("keeps the first sentence whole and drops the rest", () => {
    expect(firstSentence("Check one claim. Use when the user asks.")).toBe("Check one claim.");
    expect(firstSentence("支付站点。当用户选择")).toBe("支付站点。");
  });
  it("does not stop at a dot inside a name or a number", () => {
    expect(firstSentence("Build Next.js pages in v2.1 style. More.")).toBe("Build Next.js pages in v2.1 style.");
    expect(firstSentence("No full stop here")).toBe("No full stop here");
    expect(firstSentence("")).toBe("");
  });
  it("puts agents before chats before skills", () => {
    const at = (icon: "agent" | "session" | "skill", id: number) => ({ icon, id });
    expect(peopleFirst([at("skill", 1), at("session", 2), at("agent", 3), at("agent", 4)]).map((h) => h.id)).toEqual([3, 4, 2, 1]);
  });
});
