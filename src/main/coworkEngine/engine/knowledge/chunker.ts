/**
 * Document chunker. Splits text into retrieval-sized units using paragraph,
 * sliding-window or semantic (heading-aware) strategies.
 *
 * Concatenating chunk contents in sequence order covers the source text;
 * sliding-window overlaps duplicate seam spans by design, and semantic
 * chunks prepend a heading breadcrumb so a section title stays searchable.
 */

import { estimateTokens } from '../llm';
import {
  CHUNK_MIN_TOKENS,
  CHUNK_OVERLAP_TOKENS,
  CHUNK_TARGET_TOKENS,
} from '../shared/domainConstants';

// ---------------------------------------------------------------------------
// Public shapes
// ---------------------------------------------------------------------------

/** One chunk ready to persist; `id` is caller-local until storage assigns one. */
export interface ChunkInput {
  readonly id: string;
  readonly documentId: string;
  readonly seq: number;
  readonly content: string;
  readonly tokenCount: number;
}

export type ChunkStrategy = 'paragraph' | 'sliding' | 'semantic';

export interface ChunkOptions {
  readonly targetTokens?: number;
  readonly overlapTokens?: number;
  readonly minTokens?: number;
  readonly strategy?: ChunkStrategy;
}

// ---------------------------------------------------------------------------
// Sentence splitting
// ---------------------------------------------------------------------------

/** Titles, Latin and calendar abbreviations whose period must not end a sentence. */
const ABBREVIATIONS: ReadonlySet<string> = new Set([
  'dr', 'mr', 'mrs', 'ms', 'prof', 'sr', 'jr', 'st', 'mt', 'ft', 'gen', 'sen',
  'rep', 'gov', 'capt', 'sgt', 'col', 'maj', 'lt', 'rev', 'hon', 'pres',
  'vs', 'etc', 'eg', 'ie', 'viz', 'al', 'cf', 'ca', 'approx',
  'fig', 'figs', 'no', 'nos', 'vol', 'ch', 'sec', 'pp', 'p',
  'inc', 'ltd', 'co', 'corp', 'ave', 'blvd', 'dept', 'univ', 'assn', 'edu',
  'am', 'pm', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept',
  'oct', 'nov', 'dec', 'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs',
  'fri', 'sat', 'sun',
]);

/** Characters that may open a sentence after terminal punctuation and space. */
const SENTENCE_START = /[[\]{}("'“‘'«A-Z0-9]/;

/** Word characters scanned back for the token before a punctuation offset. */
const WORD_CHAR = /[A-Za-z0-9.'\u2019-]/;

interface TokenBefore {
  readonly raw: string;
  readonly isNumeric: boolean;
}

/** The word fragment ending just before punctuation offset `end`. */
function tokenEndingAt(text: string, end: number): TokenBefore {
  let start = end;
  while (start > 0 && WORD_CHAR.test(text[start - 1])) start -= 1;
  const raw = text.slice(start, end);
  const isNumeric = raw.length > 0 && /^[\d.,]+$/.test(raw);
  return { raw, isNumeric };
}

/**
 * A terminal-punctuation offset is protected when the preceding token is a
 * known abbreviation, a personal initial or an ellipsis run. Pure numbers are
 * valid sentence ends; decimals never reach this test because "3.5" has no
 * whitespace after the dot.
 */
function isProtectedBreak(token: TokenBefore): boolean {
  if (token.raw.length === 0) return true;
  const normalized = token.raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normalized.length === 0) return true;
  if (ABBREVIATIONS.has(normalized)) return true;
  if (token.raw.length === 1 && /[A-Z]/.test(token.raw)) return true;
  return false;
}

/** Split prose into sentences, respecting abbreviations and initials. */
export function splitSentences(text: string): string[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) return [];
  const breaks: number[] = [];
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === '.' || ch === '!' || ch === '?') {
      let j = i + 1;
      if (j < trimmed.length && !/\s/.test(trimmed[j])) {
        i = j;
        continue;
      }
      while (j < trimmed.length && /\s/.test(trimmed[j])) j += 1;
      if (j >= trimmed.length) break;
      if (SENTENCE_START.test(trimmed[j])) {
        const token = tokenEndingAt(trimmed, i);
        if (!token.isNumeric && isProtectedBreak(token)) {
          i = j;
          continue;
        }
        breaks.push(i + 1);
      }
      i = j;
      continue;
    }
    i += 1;
  }
  const sentences: string[] = [];
  let cursor = 0;
  for (const breakAt of breaks) {
    const piece = trimmed.slice(cursor, breakAt).trim();
    if (piece.length > 0) sentences.push(piece);
    cursor = breakAt;
  }
  const tail = trimmed.slice(cursor).trim();
  if (tail.length > 0) sentences.push(tail);
  return sentences;
}

// ---------------------------------------------------------------------------
// Paragraph and heading segmentation
// ---------------------------------------------------------------------------

/** Split on blank-line boundaries, keeping internal single newlines intact. */
export function splitParagraphs(text: string): string[] {
  return text
    .split(/\n[ \t]*\n+/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
}

/** ATX markdown heading: 1-6 '#' followed by whitespace and a title. */
const HEADING_LINE = /^(#{1,6})[ \t]+(.+?)[ \t]*#*$/;

interface Section {
  readonly headingLines: readonly string[];
  readonly paragraphs: string[];
}

/** Walk lines into sections keyed by their heading path. */
function splitSections(text: string): Section[] {
  const sections: Section[] = [];
  let headingLines: string[] = [];
  let paragraphs: string[] = [];
  let buffer: string[] = [];

  const flushParagraph = (): void => {
    if (buffer.length === 0) return;
    paragraphs.push(buffer.join('\n').trim());
    buffer = [];
  };
  const openSection = (heading: string[] | null): void => {
    flushParagraph();
    if (paragraphs.length > 0 || heading === null) {
      sections.push({ headingLines, paragraphs });
      paragraphs = [];
    }
    if (heading !== null) headingLines = heading;
  };

  for (const line of text.split('\n')) {
    const headingMatch = HEADING_LINE.exec(line.trim());
    if (headingMatch !== null) {
      openSection([...headingLines, line.trim()]);
      continue;
    }
    if (line.trim().length === 0) {
      flushParagraph();
      continue;
    }
    buffer.push(line);
  }
  flushParagraph();
  if (paragraphs.length > 0 || sections.length === 0) {
    sections.push({ headingLines, paragraphs });
  }
  return sections.filter((section) => section.paragraphs.length > 0);
}

/** Render a section's heading breadcrumb for chunk-context injection. */
function renderHeadingContext(headingLines: readonly string[]): string {
  if (headingLines.length === 0) return '';
  return headingLines.join('\n');
}

// ---------------------------------------------------------------------------
// Paragraph packing
// ---------------------------------------------------------------------------

/** Hard-split one over-long paragraph at sentence, then word, boundaries. */
function splitOversizedParagraph(paragraph: string, targetTokens: number): string[] {
  const sentences = splitSentences(paragraph);
  if (sentences.length <= 1) {
    const words = paragraph.split(/\s+/).filter((word) => word.length > 0);
    const pieces: string[] = [];
    let current: string[] = [];
    let currentTokens = 0;
    for (const word of words) {
      const wordTokens = estimateTokens(word);
      if (currentTokens > 0 && currentTokens + wordTokens > targetTokens) {
        pieces.push(current.join(' '));
        current = [];
        currentTokens = 0;
      }
      current.push(word);
      currentTokens += wordTokens;
    }
    if (current.length > 0) pieces.push(current.join(' '));
    return pieces;
  }
  const pieces: string[] = [];
  let current: string[] = [];
  let currentTokens = 0;
  for (const sentence of sentences) {
    const sentenceTokens = estimateTokens(sentence);
    if (currentTokens > 0 && currentTokens + sentenceTokens > targetTokens) {
      pieces.push(current.join(' '));
      current = [];
      currentTokens = 0;
    }
    current.push(sentence);
    currentTokens += sentenceTokens;
  }
  if (current.length > 0) pieces.push(current.join(' '));
  return pieces;
}

/** Pack paragraphs into chunks, folding a trailing sliver into its predecessor. */
function packParagraphs(
  units: readonly string[],
  targetTokens: number,
  minTokens: number,
): string[][] {
  const chunks: string[][] = [];
  let current: string[] = [];
  let currentTokens = 0;

  const flush = (): void => {
    if (current.length === 0) return;
    chunks.push(current);
    current = [];
    currentTokens = 0;
  };

  for (const unit of units) {
    let unitTokens = estimateTokens(unit);
    if (unitTokens <= targetTokens) {
      if (currentTokens > 0 && currentTokens + unitTokens > targetTokens) flush();
      current.push(unit);
      currentTokens += unitTokens;
      continue;
    }
    flush();
    const pieces = splitOversizedParagraph(unit, targetTokens);
    for (const piece of pieces) {
      unitTokens = estimateTokens(piece);
      if (currentTokens > 0 && currentTokens + unitTokens > targetTokens) flush();
      current.push(piece);
      currentTokens += unitTokens;
    }
  }
  flush();

  if (chunks.length >= 2) {
    const last = chunks[chunks.length - 1];
    const lastTokens = last.reduce((sum, piece) => sum + estimateTokens(piece), 0);
    if (lastTokens < minTokens) {
      const previous = chunks[chunks.length - 2];
      chunks[chunks.length - 2] = [...previous, ...last];
      chunks.pop();
    }
  }
  return chunks;
}

// ---------------------------------------------------------------------------
// Sliding-window strategy
// ---------------------------------------------------------------------------

/** Fixed windows with an overlap tail so boundary-spanning facts survive. */
function slidingWindows(
  text: string,
  targetTokens: number,
  overlapTokens: number,
): string[] {
  const units = splitSentences(text);
  const usable = units.length > 0 ? units : text.split(/\s+/).filter((w) => w.length > 0);
  const windows: string[] = [];
  let window: string[] = [];
  let windowTokens = 0;

  for (const unit of usable) {
    const unitTokens = estimateTokens(unit);
    if (windowTokens > 0 && windowTokens + unitTokens > targetTokens) {
      windows.push(window.join(' '));
      const tail: string[] = [];
      let tailTokens = 0;
      for (let i = window.length - 1; i >= 0; i -= 1) {
        const pieceTokens = estimateTokens(window[i] ?? '');
        if (tailTokens + pieceTokens > overlapTokens && tail.length > 0) break;
        tail.unshift(window[i] ?? '');
        tailTokens += pieceTokens;
      }
      window = tail;
      windowTokens = tailTokens;
    }
    window.push(unit);
    windowTokens += unitTokens;
  }
  if (window.length > 0) windows.push(window.join(' '));
  return windows;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Chunk a document body. Empty text yields no chunks; a short document yields
 * exactly one; over-long paragraphs are hard-split at sentence/word edges.
 */
export function chunkDocument(text: string, opts: ChunkOptions = {}): ChunkInput[] {
  const targetTokens = Math.max(32, opts.targetTokens ?? CHUNK_TARGET_TOKENS);
  const overlapTokens = Math.min(
    Math.max(0, opts.overlapTokens ?? CHUNK_OVERLAP_TOKENS),
    Math.floor(targetTokens / 2),
  );
  const minTokens = Math.min(Math.max(8, opts.minTokens ?? CHUNK_MIN_TOKENS), targetTokens);
  const strategy: ChunkStrategy = opts.strategy ?? 'semantic';

  const trimmed = text.trim();
  if (trimmed.length === 0) return [];

  if (strategy === 'sliding') {
    const windows = slidingWindows(trimmed, targetTokens, overlapTokens);
    return windows.map((content, index) => makeChunk(content, index + 1));
  }

  if (strategy === 'semantic') {
    const sections = splitSections(trimmed);
    const bodies: string[] = [];
    for (const section of sections) {
      const context = renderHeadingContext(section.headingLines);
      const packed = packParagraphs(section.paragraphs, targetTokens, minTokens);
      for (const pieces of packed) {
        const body = pieces.join('\n\n');
        bodies.push(context.length > 0 ? `${context}\n\n${body}` : body);
      }
    }
    if (bodies.length === 0) return [makeChunk(trimmed, 1)];
    if (bodies.length === 1 && estimateTokens(bodies[0] ?? '') < minTokens) {
      return [makeChunk(bodies[0] ?? '', 1)];
    }
    return bodies.map((content, index) => makeChunk(content, index + 1));
  }

  const paragraphs = splitParagraphs(trimmed);
  if (paragraphs.length === 0) return [];
  const packed = packParagraphs(paragraphs, targetTokens, minTokens);
  return packed.map((pieces, index) => makeChunk(pieces.join('\n\n'), index + 1));
}

/** Assemble a ChunkInput with a caller-local id and 1-based seq. */
function makeChunk(content: string, seq: number): ChunkInput {
  return {
    id: `chunk-${String(seq).padStart(4, '0')}`,
    documentId: '',
    seq,
    content,
    tokenCount: estimateTokens(content),
  };
}
