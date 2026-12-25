import { afterEach, describe, expect, it } from "vitest";
import {
  REPLY_QUOTE_MAX_CHARS,
  REPLY_QUOTE_MAX_LINES,
  replyQuoteBlock,
  useSessionReplyStore,
} from "./session-reply-store";

afterEach(() => useSessionReplyStore.getState().clearReply());

describe("session reply store", () => {
  it("holds one reply at a time and clears it", () => {
    const store = useSessionReplyStore.getState();
    store.setReply({ turnId: "t1", author: "You", content: "first" });
    expect(useSessionReplyStore.getState().reply?.turnId).toBe("t1");
    store.setReply({ turnId: "t2", author: "Nova", content: "second" });
    expect(useSessionReplyStore.getState().reply?.turnId).toBe("t2");
    store.clearReply();
    expect(useSessionReplyStore.getState().reply).toBeNull();
  });

  it("quotes the author and every line as markdown, blank lines kept as bare >", () => {
    const block = replyQuoteBlock({
      turnId: "t1",
      author: "Nova",
      content: "line one\n\nline three",
    });
    expect(block.split("\n")).toEqual([
      "> In reply to Nova:",
      "> line one",
      ">",
      "> line three",
    ]);
  });

  it("clips a long message to a quote: the line cap wins, then a character cap", () => {
    const manyLines = replyQuoteBlock({
      turnId: "t1",
      author: "Nova",
      content: Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n"),
    });
    expect(manyLines.split("\n")).toHaveLength(REPLY_QUOTE_MAX_LINES + 2); // author + lines + …
    expect(manyLines.endsWith("> …")).toBe(true);

    const longLine = replyQuoteBlock({
      turnId: "t1",
      author: "Nova",
      content: "x".repeat(REPLY_QUOTE_MAX_CHARS * 2),
    });
    expect(longLine.length).toBeLessThan(REPLY_QUOTE_MAX_CHARS + 40);
    expect(longLine.endsWith("…")).toBe(true);
  });
});
