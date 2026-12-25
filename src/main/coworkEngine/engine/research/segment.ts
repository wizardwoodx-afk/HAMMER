/**
 * Sentence segmentation for claim extraction.
 *
 * Terminators are respected along with closing quotes, abbreviations,
 * decimals and paragraph breaks. Spans tile the input so slicing by offset
 * reproduces the original text, which is what span-based citations rely on.
 */

import type { SentenceSpan } from "./types";
import { isStopword } from "./textstats";

const ABBREVIATIONS: readonly string[] = Object.freeze([
  "approx.", "assoc.", "dept.", "univ.", "dist.", "est.", "fig.", "eq.",
  "no.", "vol.", "pp.", "ed.", "cf.", "ca.", "al.", "vs.", "etc.", "e.g.",
  "i.e.", "prof.", "dr.", "mr.", "mrs.", "ms.", "st.", "jr.", "sr.",
  "inc.", "ltd.", "llc.", "co.", "corp.", "ph.d.", "u.s.", "u.k.", "u.n.",
  "jan.", "feb.", "mar.", "apr.", "jun.", "jul.", "aug.", "sep.", "sept.",
  "oct.", "nov.", "dec.", "gen.", "sen.", "rep.", "gov.", "capt.", "sgt.",
  "rev.", "hon.", "p.m.", "a.m.",
].sort((a, b) => b.length - a.length));

const CLOSERS = new Set(["\"", "'", ")", "]", "}", "\u201D", "\u2019"]);
const TERMINATORS = new Set([".", "!", "?", "\u2026"]);

function isWhitespace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === undefined;
}

function precedingWord(text: string, terminatorIndex: number): string {
  let start = terminatorIndex - 1;
  while (start >= 0 && !isWhitespace(text[start]) && text[start] !== "(") start -= 1;
  return text.slice(start + 1, terminatorIndex + 1).toLowerCase();
}

function isAbbreviation(text: string, terminatorIndex: number): boolean {
  const word = precedingWord(text, terminatorIndex);
  if (word.length === 0) return false;
  if (ABBREVIATIONS.includes(word)) return true;
  if (/^[a-z]\.$/.test(word)) return true;
  if (/[0-9]/.test(text.slice(Math.max(0, terminatorIndex - 1), terminatorIndex))) return true;
  return false;
}

/** Split one paragraph into sentence spans with absolute offsets. */
export function splitParagraph(paragraph: string, baseOffset: number): readonly SentenceSpan[] {
  const spans: SentenceSpan[] = [];
  const length = paragraph.length;
  if (length === 0) return spans;

  let start = 0;
  let index = 0;
  while (index < length) {
    const ch = paragraph[index];
    if (ch === undefined || !TERMINATORS.has(ch)) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < length && CLOSERS.has(paragraph[end] ?? "")) end += 1;

    let next = end;
    while (next < length && isWhitespace(paragraph[next])) next += 1;
    const atEnd = next >= length;
    const nextCh = atEnd ? "" : paragraph[next] ?? "";
    const newlineBetween = paragraph.slice(end, next).includes("\n");

    if (ch === "." && isAbbreviation(paragraph, index) && !newlineBetween && !atEnd) {
      index = end;
      continue;
    }

    const boundary =
      atEnd ||
      newlineBetween ||
      /[A-Z0-9\u00C0-\u024F"'(\u201C[]/.test(nextCh) ||
      ch !== ".";

    if (!boundary) {
      index = end;
      continue;
    }

    spans.push({ start: start + baseOffset, end: next + baseOffset, text: paragraph.slice(start, next) });
    start = next;
    index = next;
  }
  if (start < length) {
    spans.push({ start: start + baseOffset, end: length + baseOffset, text: paragraph.slice(start) });
  }
  return spans;
}

/** True when a sentence is substantive enough to be a claim. */
export function isClaimGrade(sentence: string): boolean {
  const clean = sentence.replace(/\s+/g, " ").trim();
  if (clean.length < 24 || clean.length > 1200) return false;
  if (!/[a-zA-Z]/.test(clean)) return false;
  if (/^[-*•>#|\d]+\s*$/.test(clean)) return false;
  const words = clean.split(" ");
  if (words.length < 5) return false;
  const hasVerbish = words.some((word) => {
    const token = word.toLowerCase().replace(/[^a-z]/g, "");
    return token.length >= 3 && !isStopword(token) && !/^[A-Z]{2,}$/.test(word);
  });
  return hasVerbish;
}

/** Split full text into claim-grade sentence spans. */
export function splitSentences(
  text: string,
  options: { readonly keepFragments?: boolean } = {},
): readonly SentenceSpan[] {
  const keep = options.keepFragments ?? false;
  const paragraphs = text.split(/\n{2,}|\r\n{2,}/);
  const spans: SentenceSpan[] = [];
  let offset = 0;
  for (const paragraph of paragraphs) {
    for (const span of splitParagraph(paragraph, offset)) {
      if (keep || isClaimGrade(span.text)) spans.push(span);
    }
    offset += paragraph.length + 2;
  }
  return spans;
}

/** Cheap sentence count. */
export function countSentences(text: string): number {
  return splitSentences(text).length;
}
