/**
 * TTS chunking rules.
 *
 * Splits speakable text into bounded chunks for time-to-first-audio, memory,
 * and clean cancellation units. Sentence boundaries are abbreviation-aware;
 * oversized sentences hard-split at clause punctuation, then words; adjacent
 * sentences are greedily packed under the caps. Each chunk carries the
 * inherited prosody and an estimated duration.
 */
import type { EmphasisLevel, Prosody, ProsodySpan, SpeakChunk } from '../types';
import { mergeSpans } from './ssml';

/** Tokens that must not end a sentence when followed by a period. */
const NON_TERMINAL_ABBREVIATIONS: ReadonlySet<string> = new Set([
  'dr', 'mr', 'mrs', 'ms', 'prof', 'sr', 'jr', 'st',
  'e.g', 'i.e', 'etc', 'vs', 'cf', 'al', 'approx', 'fig',
  'no', 'vol', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec'
]);

/** Split text into sentences, ignoring decimals, abbreviations, and initials. */
export function splitSentences(text: string): readonly string[] {
  const sentences: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;
    let next = i + 1;
    while (next < text.length && /\s/.test(text[next])) next += 1;
    if (next >= text.length) {
      sentences.push(text.slice(start, i + 1));
      start = next;
      continue;
    }
    if (ch === '.' && /\d/.test(text[next]) && /\d/.test(text[i - 1] ?? '')) continue;
    if (ch === '.') {
      const wordStart = text.lastIndexOf(' ', i - 1) + 1;
      const word = text.slice(wordStart, i).toLowerCase().replace(/\.+$/, '');
      if (NON_TERMINAL_ABBREVIATIONS.has(word)) continue;
      if (word.length === 1 && /[a-z]/.test(word) === false) continue;
    }
    if (ch === '?' || ch === '!') {
      let runEnd = i;
      while (runEnd + 1 < text.length && (text[runEnd + 1] === '!' || text[runEnd + 1] === '?')) runEnd += 1;
      i = runEnd;
    }
    sentences.push(text.slice(start, i + 1));
    start = i + 1;
  }
  if (start < text.length) sentences.push(text.slice(start));
  return sentences.map((s) => s.trim()).filter((s) => s.length > 0);
}

/** Hard-split one oversized sentence at the best boundary at or before the cap. */
export function hardSplit(text: string, maxChars: number): readonly string[] {
  if (text.length <= maxChars) return [text];
  const parts: string[] = [];
  let remaining = text;
  while (remaining.length > maxChars) {
    const window = remaining.slice(0, maxChars);
    let cut = -1;
    for (const punct of ['—', '–', ';', ':', ',']) {
      const index = window.lastIndexOf(punct);
      if (index > maxChars * 0.4) {
        cut = index + 1;
        break;
      }
    }
    if (cut < 0) {
      const space = window.lastIndexOf(' ');
      cut = space > maxChars * 0.4 ? space + 1 : maxChars;
    }
    parts.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining.length > 0) parts.push(remaining);
  return parts;
}

/** Estimate spoken duration of one chunk at 165 words per minute. */
export function estimateChunkMs(text: string, prosody: Prosody): number {
  const words = text.split(/\s+/).filter((w) => w.length > 0).length;
  const punctuationPauses = (text.match(/[,;:.!?—–]/g) ?? []).length;
  const baseMs = (words / 165) * 60_000;
  const total = (baseMs + punctuationPauses * 120) / Math.max(0.25, prosody.rate);
  return Math.max(150, Math.round(total));
}

/** Chunk size and sentence-count caps. */
export interface ChunkerConfig {
  readonly maxChunkChars: number;
  readonly maxChunkSentences: number;
  readonly maxBreakMs: number;
}

/** Conservative chunking defaults. */
export const DEFAULT_CHUNKER_CONFIG: Readonly<ChunkerConfig> = Object.freeze({
  maxChunkChars: 220,
  maxChunkSentences: 4,
  maxBreakMs: 2_000
});

/** Build SpeakChunks from parsed prosody spans. */
export function chunkSpans(spans: readonly ProsodySpan[], config: ChunkerConfig): readonly SpeakChunk[] {
  const merged = mergeSpans(spans);
  const chunks: SpeakChunk[] = [];
  interface Candidate {
    readonly text: string;
    readonly prosody: Prosody;
    readonly emphasis: EmphasisLevel | null;
    readonly breakBeforeMs: number;
  }
  const candidates: Candidate[] = [];
  for (const span of merged) {
    const sentences = splitSentences(span.text);
    if (sentences.length === 0) {
      if (span.breakBeforeMs > 0 && candidates.length > 0) {
        const last = candidates[candidates.length - 1];
        candidates[candidates.length - 1] = { ...last, breakBeforeMs: last.breakBeforeMs + span.breakBeforeMs };
      }
      continue;
    }
    for (let i = 0; i < sentences.length; i++) {
      candidates.push({
        text: sentences[i],
        prosody: span.prosody,
        emphasis: span.emphasis,
        breakBeforeMs: i === 0 ? span.breakBeforeMs : 0
      });
    }
  }

  let index = 0;
  let i = 0;
  while (i < candidates.length) {
    let text = candidates[i].text;
    let sentenceCount = 1;
    const breakBeforeMs = candidates[i].breakBeforeMs;
    const prosody = candidates[i].prosody;
    const emphasis = candidates[i].emphasis;
    if (text.length > config.maxChunkChars) {
      const parts = hardSplit(text, config.maxChunkChars);
      for (let p = 0; p < parts.length; p++) {
        chunks.push({
          index: index++,
          text: parts[p],
          prosody,
          emphasis,
          breakBeforeMs: p === 0 ? breakBeforeMs : 0,
          estimatedMs: estimateChunkMs(parts[p], prosody)
        });
      }
      i += 1;
      continue;
    }
    let j = i + 1;
    while (
      j < candidates.length &&
      sentenceCount < config.maxChunkSentences &&
      text.length + 1 + candidates[j].text.length <= config.maxChunkChars &&
      candidates[j].breakBeforeMs === 0
    ) {
      text = `${text} ${candidates[j].text}`;
      sentenceCount += 1;
      j += 1;
    }
    chunks.push({
      index: index++,
      text,
      prosody,
      emphasis,
      breakBeforeMs: Math.min(breakBeforeMs, config.maxBreakMs),
      estimatedMs: estimateChunkMs(text, prosody)
    });
    i = j;
  }
  return chunks;
}

/** Total estimated speaking duration including breaks. */
export function totalEstimatedMs(chunks: readonly SpeakChunk[]): number {
  return chunks.reduce((acc, chunk) => acc + chunk.breakBeforeMs + chunk.estimatedMs, 0);
}

/** Chunk plain text without markup. */
export function chunkPlainText(text: string, prosody: Prosody, config: ChunkerConfig): readonly SpeakChunk[] {
  return chunkSpans(
    [{ text, prosody, emphasis: null, breakBeforeMs: 0, sourceStart: 0, sourceEnd: text.length }],
    config
  );
}
