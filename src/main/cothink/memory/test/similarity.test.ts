import { describe, expect, it } from "vitest";
import {
  contentFingerprint,
  isNegated,
  jaccard,
  normalizeContent,
  numbersIn,
  overlapCoefficient,
  overlapSimilarity,
  polarityClash,
  sentencesOf,
  sharedTokenCount,
  sharedTokens,
  similarity,
  tokenize,
} from "@co-think/memory";

describe("normalization and tokenization", () => {
  it("normalizes case, whitespace, and edge punctuation", () => {
    expect(normalizeContent("  Hello,   WORLD! ")).toBe("hello, world");
    expect(normalizeContent("...")).toBe("");
  });

  it("tokenizes to words of at least three characters", () => {
    expect(tokenize("The quick brown fox")).toEqual(["the", "quick", "brown", "fox"]);
    expect(tokenize("a I am ok yes")).toEqual(["yes"]);
  });
});

describe("set similarity", () => {
  it("computes Jaccard and overlap coefficients", () => {
    expect(jaccard(["a", "b"], ["b", "c"])).toBeCloseTo(1 / 3, 6);
    expect(jaccard([], ["b"])).toBe(0);
    expect(overlapCoefficient(["a", "b"], ["b", "c"])).toBeCloseTo(0.5, 6);
    expect(overlapCoefficient([], [])).toBe(0);
  });

  it("compares texts and reports shared tokens", () => {
    const sim = similarity("weekly review moves to sunday", "weekly review moves to monday");
    expect(sim).toBeCloseTo(3 / 5, 6);
    expect(overlapSimilarity("weekly review moves to sunday", "weekly review moves to monday")).toBeCloseTo(3 / 4, 6);
    expect(sharedTokens("alpha beta gamma", "gamma beta delta")).toEqual(["beta", "gamma"]);
    expect(sharedTokenCount("alpha beta gamma", "gamma beta delta")).toBe(2);
  });
});

describe("fingerprints, numbers, negation", () => {
  it("fingerprints normalized content deterministically", () => {
    expect(contentFingerprint("Same Text")).toBe(contentFingerprint("  same   text "));
    expect(contentFingerprint("same text")).not.toBe(contentFingerprint("different text"));
    expect(contentFingerprint("anything")).toMatch(/^[0-9a-f]{16}$/);
  });

  it("extracts numbers in order", () => {
    expect(numbersIn("I owe 42.5 by the 3rd, maybe -2")).toEqual([42.5, 3, -2]);
    expect(numbersIn("no digits here")).toEqual([]);
  });

  it("detects negation and polarity clashes", () => {
    expect(isNegated("I don't like it")).toBe(true);
    expect(isNegated("I dislike it")).toBe(false);
    expect(isNegated("it isn't done")).toBe(true);
    expect(polarityClash("I like tea", "I don't like tea")).toBe(true);
    expect(polarityClash("I like tea", "I love tea")).toBe(false);
  });

  it("splits sentences on terminal punctuation and newlines", () => {
    expect(sentencesOf("One thing. Two things! Three?\nFour more")).toEqual([
      "One thing.",
      "Two things!",
      "Three?",
      "Four more",
    ]);
  });
});
