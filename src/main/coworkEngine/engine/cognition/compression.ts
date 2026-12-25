// Context compression strategies.
//
// Four pure strategies reduce a text to a token budget: head and tail
// truncation, extractive sentence selection, and a hierarchical summary of
// summaries. Accounting is returned alongside the text.

import { clampRange, roundTo, type CognitionConfig } from './types';

/** Available compression strategies. */
export type CompressionStrategy = 'head' | 'tail' | 'extractive' | 'hierarchical';

export const COMPRESSION_STRATEGIES: readonly CompressionStrategy[] = Object.freeze([
  'head',
  'tail',
  'extractive',
  'hierarchical',
]);

/** True when a value names a compression strategy. */
export function isCompressionStrategy(value: unknown): value is CompressionStrategy {
  return typeof value === 'string' && (COMPRESSION_STRATEGIES as readonly string[]).includes(value);
}

/** Options for one compression call. */
export interface CompressionOptions {
  readonly strategy?: CompressionStrategy;
  readonly tokenBudget?: number;
  readonly query?: string;
  readonly minSentenceLength?: number;
}

/** Compressed text with honest token accounting. */
export interface CompressionResult {
  readonly text: string;
  readonly strategy: CompressionStrategy;
  readonly tokensBefore: number;
  readonly tokensAfter: number;
  readonly droppedSegments: number;
  readonly sentencesKept: number;
  readonly unchanged: boolean;
}

/** Rough token estimate: about four characters per token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Split into sentences on terminal punctuation and paragraph breaks. */
export function splitSentences(text: string): readonly string[] {
  if (text.length === 0) return Object.freeze([]);
  const rough = text
    .split(/(?<=[.!?])\s+(?=[^a-z])|(?<=[.!?])\s*$|\n{2,}/g)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const out: string[] = [];
  for (const segment of rough) {
    if (segment.length <= 400) {
      out.push(segment);
      continue;
    }
    for (const line of segment.split(/\n+/)) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      for (let i = 0; i < trimmed.length; i += 400) {
        const chunk = trimmed.slice(i, i + 400).trim();
        if (chunk.length > 0) out.push(chunk);
      }
    }
  }
  return Object.freeze(out);
}

/** Split into blank-line-separated paragraph blocks. */
export function splitParagraphs(text: string): readonly string[] {
  return Object.freeze(
    text
      .split(/\n{2,}/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0),
  );
}

const MIN_SENTENCE = 12;
const MAX_SENTENCE = 600;

function tokenSet(text: string): ReadonlySet<string> {
  return new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length > 1));
}

function positionPrior(index: number, total: number): number {
  if (total <= 1) return 1;
  const relative = index / Math.max(1, total - 1);
  const lead = Math.exp(-relative * 3);
  const tail = Math.exp(-Math.pow((1 - relative) * 4, 2));
  return clampRange(0.35 + 0.65 * lead + 0.25 * tail, 0, 1.1);
}

function densityScore(tokens: ReadonlySet<string>, count: number): number {
  if (count === 0) return 0;
  const prior = count < 4 ? 0.4 : count > 60 ? 0.6 : 1;
  return clampRange((tokens.size / count) * prior, 0, 1);
}

/** One scored sentence from extractive selection. */
export interface ScoredSentence {
  readonly index: number;
  readonly text: string;
  readonly tokens: number;
  readonly score: number;
}

/** Score every sentence by query overlap, position and information density. */
export function scoreSentences(text: string, query?: string): readonly ScoredSentence[] {
  const sentences = splitSentences(text);
  const queryTokens = tokenSet(query ?? '');
  return Object.freeze(
    sentences.map((sentence, index) => {
      const tokens = tokenSet(sentence);
      const tokenCount = sentence.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1).length;
      let hits = 0;
      for (const token of queryTokens) if (tokens.has(token)) hits++;
      const overlap = queryTokens.size === 0 ? 0 : hits / queryTokens.size;
      const score = 0.5 * overlap + 0.28 * positionPrior(index, sentences.length) + 0.22 * densityScore(tokens, tokenCount);
      return { index, text: sentence, tokens: estimateTokens(sentence), score: roundTo(score, 4) };
    }),
  );
}

function truncateStrategy(text: string, budget: number, keep: 'head' | 'tail'): CompressionResult {
  const tokensBefore = estimateTokens(text);
  const marker = keep === 'head' ? '\n[... truncated]' : '[truncated ...]\n';
  const sentences = splitSentences(text);
  if (sentences.length === 0) {
    const charBudget = Math.max(1, budget * 4);
    const cut =
      keep === 'head'
        ? text.slice(0, charBudget) + (text.length > charBudget ? marker : '')
        : (text.length > charBudget ? marker : '') + text.slice(Math.max(0, text.length - charBudget));
    return {
      text: cut,
      strategy: keep,
      tokensBefore,
      tokensAfter: estimateTokens(cut),
      droppedSegments: text.length > charBudget ? 1 : 0,
      sentencesKept: 0,
      unchanged: text.length <= charBudget,
    };
  }
  const ordered = keep === 'head' ? [...sentences] : [...sentences].reverse();
  const kept: string[] = [];
  let used = 0;
  let dropped = 0;
  for (const sentence of ordered) {
    const cost = estimateTokens(sentence) + (kept.length === 0 ? estimateTokens(marker) : 1);
    if (used + cost > budget && kept.length > 0) {
      dropped++;
      continue;
    }
    if (used + cost > budget) {
      const charBudget = Math.max(1, budget * 4 - 20);
      kept.push(
        keep === 'head' ? sentence.slice(0, charBudget) : sentence.slice(Math.max(0, sentence.length - charBudget)),
      );
      dropped += sentences.length - 1;
      break;
    }
    kept.push(sentence);
    used += cost;
  }
  const pieces = keep === 'head' ? kept : [...kept].reverse();
  let out = pieces.join(' ');
  if (dropped > 0) out = keep === 'head' ? out + marker : marker + out;
  return {
    text: out,
    strategy: keep,
    tokensBefore,
    tokensAfter: estimateTokens(out),
    droppedSegments: dropped,
    sentencesKept: pieces.length,
    unchanged: dropped === 0 && tokensBefore <= budget,
  };
}

function extractiveStrategy(text: string, budget: number, query: string | undefined, minLength: number): CompressionResult {
  const tokensBefore = estimateTokens(text);
  const scored = scoreSentences(text, query);
  const eligible = scored.filter(
    (sentence) => sentence.text.length >= Math.max(1, minLength) && sentence.text.length <= MAX_SENTENCE && sentence.score > 0.08,
  );
  const ranked = [...eligible].sort((a, b) => b.score - a.score || a.index - b.index);
  const chosen: ScoredSentence[] = [];
  let used = 0;
  for (const sentence of ranked) {
    const cost = sentence.tokens + (chosen.length === 0 ? 0 : 1);
    if (used + cost <= budget) {
      chosen.push(sentence);
      used += cost;
    }
    if (used >= budget) break;
  }
  if (chosen.length === 0) {
    return { ...truncateStrategy(text, budget, 'head'), strategy: 'extractive' };
  }
  chosen.sort((a, b) => a.index - b.index);
  const out = chosen.map((sentence) => sentence.text).join(' ');
  return {
    text: out,
    strategy: 'extractive',
    tokensBefore,
    tokensAfter: estimateTokens(out),
    droppedSegments: Math.max(0, scored.length - chosen.length),
    sentencesKept: chosen.length,
    unchanged: chosen.length === scored.length && tokensBefore <= budget,
  };
}

function hierarchicalStrategy(text: string, budget: number, query: string | undefined, minLength: number): CompressionResult {
  const tokensBefore = estimateTokens(text);
  const paragraphs = splitParagraphs(text);
  const chunkBudget = Math.max(64, budget * 2);
  const chunks: string[] = [];
  let current: string[] = [];
  let currentTokens = 0;
  for (const paragraph of paragraphs) {
    const cost = estimateTokens(paragraph);
    if (currentTokens + cost > chunkBudget && current.length > 0) {
      chunks.push(current.join('\n\n'));
      current = [];
      currentTokens = 0;
    }
    current.push(paragraph);
    currentTokens += cost;
  }
  if (current.length > 0) chunks.push(current.join('\n\n'));
  if (chunks.length <= 1) {
    return { ...extractiveStrategy(text, budget, query, minLength), strategy: 'hierarchical' };
  }
  const superBudget = Math.round(budget * 1.6);
  const pieces: string[] = [];
  let dropped = 0;
  let kept = 0;
  for (const chunk of chunks) {
    const share = Math.max(24, Math.round((estimateTokens(chunk) / Math.max(1, tokensBefore)) * superBudget));
    const result = extractiveStrategy(chunk, share, query, minLength);
    pieces.push(result.text);
    dropped += result.droppedSegments;
    kept += result.sentencesKept;
  }
  const joined = pieces.join('\n\n');
  if (estimateTokens(joined) <= budget) {
    return {
      text: joined,
      strategy: 'hierarchical',
      tokensBefore,
      tokensAfter: estimateTokens(joined),
      droppedSegments: dropped,
      sentencesKept: kept,
      unchanged: false,
    };
  }
  const finalPass = extractiveStrategy(joined, budget, query, minLength);
  return {
    text: finalPass.text,
    strategy: 'hierarchical',
    tokensBefore,
    tokensAfter: finalPass.tokensAfter,
    droppedSegments: dropped + finalPass.droppedSegments,
    sentencesKept: kept + finalPass.sentencesKept,
    unchanged: false,
  };
}

/** Compress a text to a token budget using the chosen strategy. */
export function compressContext(text: string, options: CompressionOptions = {}): CompressionResult {
  if (text.length === 0) {
    return {
      text: '',
      strategy: options.strategy ?? 'extractive',
      tokensBefore: 0,
      tokensAfter: 0,
      droppedSegments: 0,
      sentencesKept: 0,
      unchanged: true,
    };
  }
  const budget = Math.max(8, Math.floor(options.tokenBudget ?? 512));
  const strategy = options.strategy ?? 'extractive';
  const minLength = options.minSentenceLength ?? MIN_SENTENCE;
  const tokensBefore = estimateTokens(text);
  if (tokensBefore <= budget && strategy !== 'hierarchical') {
    return {
      text,
      strategy,
      tokensBefore,
      tokensAfter: tokensBefore,
      droppedSegments: 0,
      sentencesKept: splitSentences(text).length,
      unchanged: true,
    };
  }
  switch (strategy) {
    case 'head':
      return truncateStrategy(text, budget, 'head');
    case 'tail':
      return truncateStrategy(text, budget, 'tail');
    case 'hierarchical':
      return hierarchicalStrategy(text, budget, options.query, minLength);
    case 'extractive':
    default:
      return extractiveStrategy(text, budget, options.query, minLength);
  }
}

/** Injectable compressor holding the module's default budget. */
export class ContextCompressor {
  constructor(private readonly config: CognitionConfig) {}

  /** Compress with the configured budget when the caller omits one. */
  compress(text: string, options: CompressionOptions = {}): CompressionResult {
    return compressContext(text, {
      tokenBudget: this.config.compressionDefaultBudget,
      ...options,
    });
  }
}
