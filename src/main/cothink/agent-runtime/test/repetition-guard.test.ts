import { describe, expect, it } from "vitest";
import { RepetitionWatch } from "../src/repetition-guard.js";

const CHECK_SIZE = 16_000;

describe("RepetitionWatch", () => {
  it("does not trip on a long healthy answer", () => {
    const watch = new RepetitionWatch();
    let text = "";
    for (let i = 0; i < 900; i++) {
      text += `Item ${i}: the quick brown fox jumps over the lazy dog number ${i}.\n`;
    }
    expect(text.length).toBeGreaterThan(CHECK_SIZE * 2);
    expect(watch.feed(text)).toBe(false);
  });

  it("trips when one line dominates the block", () => {
    const watch = new RepetitionWatch();
    const repeated = "We must continue the operation as planned.\n".repeat(600);
    expect(repeated.length).toBeGreaterThan(CHECK_SIZE);
    expect(watch.feed(repeated)).toBe(true);
  });

  it("trips on a repeated phrase without newlines", () => {
    const watch = new RepetitionWatch();
    const phrase = "and then the system reported the same result again and again ";
    const repeated = phrase.repeat(Math.ceil(CHECK_SIZE / phrase.length) + 2);
    expect(watch.feed(repeated)).toBe(true);
  });

  it("handles deltas split across several feeds", () => {
    const watch = new RepetitionWatch();
    const chunk = "repeat this exact sentence over and over without progress ".repeat(400);
    let tripped = false;
    for (let i = 0; i < chunk.length; i += 512) {
      if (watch.feed(chunk.slice(i, i + 512))) tripped = true;
    }
    expect(tripped).toBe(true);
  });

  it("stays tripped after the first detection", () => {
    const watch = new RepetitionWatch();
    const repeated = "again and again and again ".repeat(1200);
    expect(watch.feed(repeated)).toBe(true);
    expect(watch.feed("now something new")).toBe(true);
  });
});
