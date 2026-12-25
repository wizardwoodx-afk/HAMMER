/**
 * Message chunking (message-mapping): split oversized outbound text at
 * platform limits (Telegram 4096, Discord 2000, Slack ~4000, WhatsApp 65536,
 * Matrix 32768 conservative) preferring paragraph → line → sentence → word
 * breaks, with hard-slicing as the last resort, mention-token-safe cuts,
 * optional code-fence rebalancing across chunks, and continuation markers.
 *
 * Exactness contract: with `balanceFences: false` (default) and
 * `marker: 'none'` the concatenation of chunk texts equals the input.
 */
import { ValidationError } from '../../../core/errors/index.js';

/** Platform hard character limits for one message. */
export const PLATFORM_MESSAGE_LIMITS: Readonly<Record<string, number>> = {
  telegram: 4096,
  discord: 2000,
  slack: 4000,
  whatsapp: 65536,
  matrix: 32768,
  teams: 16384,
};

/** Chunking options. */
export interface ChunkOptions {
  /** Maximum characters per chunk (inclusive). */
  maxChars: number;
  /** Rebalance ``` fences so every chunk is valid standalone text (default false). */
  balanceFences?: boolean;
  /** Continuation marker appended to non-final chunks (default 'none'). */
  marker?: 'none' | 'ellipsis';
  /** Chars reserved for fence closes / markers at the tail (default 5). */
  reserve?: number;
}

/** One chunk of a chunked message. */
export interface MessageChunk {
  /** Chunk text (≤ maxChars, inclusive of any marker). */
  text: string;
  /** 0-based chunk index. */
  index: number;
  /** Total number of chunks. */
  total: number;
}

/** Look up a platform's limit (throws when unknown). */
export function messageLimitFor(platform: string): number {
  const limit = PLATFORM_MESSAGE_LIMITS[platform];
  if (limit === undefined) {
    throw new ValidationError(`no message limit registered for platform '${platform}'`, { platform });
  }
  return limit;
}

/** Count ``` fence lines in a piece. */
function countFences(piece: string): number {
  let count = 0;
  for (const line of piece.split('\n')) {
    if (line.trimStart().startsWith('```')) count++;
  }
  return count;
}

/** True when the char at `i` is preceded by an odd number of escape backslashes. */
function isEscaped(text: string, i: number): boolean {
  let backslashes = 0;
  let j = i - 1;
  while (j >= 0 && text[j] === '\\') {
    backslashes++;
    j--;
  }
  return backslashes % 2 === 1;
}

/**
 * Split text into chunks ≤ maxChars, preferring structural break points.
 *
 * Break preference within each chunk budget (rightmost wins per class):
 * paragraph boundary (`\n\n`) → line boundary (`\n`) → sentence end → space →
 * hard cut that never lands inside a mention token.
 */
export function chunkText(text: string, opts: ChunkOptions): MessageChunk[] {
  const maxChars = Math.max(1, Math.floor(opts.maxChars));
  const balanceFences = opts.balanceFences ?? false;
  const marker = opts.marker ?? 'none';
  const reserve = opts.reserve ?? 5;
  const budget = Math.max(1, maxChars - reserve);

  if (text.length <= maxChars) {
    return [{ text, index: 0, total: 1 }];
  }

  const raw = greedyCut(text, budget);
  if (!balanceFences && marker === 'none') {
    return raw.map((t, index) => ({ text: t, index, total: raw.length }));
  }

  // Rebalance code fences + apply continuation markers.
  const chunks: string[] = [];
  let pendingOpen = false; // a fenced block continues into the next chunk
  for (let i = 0; i < raw.length; i++) {
    let piece = raw[i]!;
    if (balanceFences) {
      if (pendingOpen) {
        // reopen the block so this chunk is standalone
        piece = '```\n' + piece;
      }
      const nowOpen = countFences(piece) % 2 === 1;
      if (nowOpen) {
        piece += '\n```';
      }
      pendingOpen = nowOpen;
    }
    if (i < raw.length - 1 && marker === 'ellipsis' && piece.length + 1 <= maxChars) {
      piece += '…';
    }
    chunks.push(piece);
  }
  return chunks.map((t, index) => ({ text: t, index, total: chunks.length }));
}

/** Greedy cut: walk the text, breaking at the best candidate ≤ budget. */
function greedyCut(text: string, budget: number): string[] {
  const out: string[] = [];
  let start = 0;
  while (text.length - start > budget) {
    const cut = findBreak(text, start, start + budget);
    out.push(text.slice(start, cut));
    start = cut;
  }
  out.push(text.slice(start));
  return out;
}

/**
 * Find the best break position (exclusive end index) in `text[start, target)`:
 * rightmost paragraph break, then line break, then sentence end, then space,
 * then a mention-safe hard cut.
 */
function findBreak(text: string, start: number, target: number): number {
  const window = text.slice(start, target);
  const para = window.lastIndexOf('\n\n');
  if (para >= 0) return start + para + 2;
  const line = window.lastIndexOf('\n');
  if (line >= 0) return start + line + 1;
  // sentence end followed by whitespace — cut AFTER the whitespace
  let sentence = -1;
  for (let i = window.length - 2; i >= 0; i--) {
    const ch = window[i]!;
    if (ch && '.!?;'.includes(ch) && /\s/.test(window[i + 1]!) && !isEscaped(window, i)) {
      sentence = i + 2;
      break;
    }
  }
  if (sentence > 0) return start + sentence;
  const space = window.lastIndexOf(' ');
  if (space >= 0) return start + space + 1;
  // hard cut, mention-safe
  return start + findTokenSafeCut(window, window.length);
}

/**
 * Find a cut point ≤ limit that does not split a mention token
 * (`<@U123>`, `<@!123>`, `<#123>`, `@handle`, `@+15551234567`).
 */
function findTokenSafeCut(window: string, limit: number): number {
  const head = window.slice(0, limit);
  const mentionAt = /(<@!?[A-Za-z0-9]*|<#[A-Za-z0-9]*|@[A-Za-z0-9_+.-]{0,32})$/.exec(head);
  if (mentionAt) {
    const cut = limit - mentionAt[0]!.length;
    if (cut > 0) return cut;
  }
  return limit;
}

/** Chunked outbound plan. */
export interface ChunkedMessagePlan {
  chunks: MessageChunk[];
  /** True when chunking happened at all. */
  chunked: boolean;
  /** Effective limit used. */
  maxChars: number;
}

/** Plan the chunks for an outbound message (per-platform limit by default). */
export function planChunks(text: string, platform: string, overrides?: Partial<ChunkOptions>): ChunkedMessagePlan {
  const maxChars = overrides?.maxChars ?? messageLimitFor(platform);
  const chunks = chunkText(text, { maxChars, ...overrides });
  return { chunks, chunked: chunks.length > 1, maxChars };
}

/** Reassemble chunk texts (exact inverse when no fences/markers were applied). */
export function joinChunks(chunks: readonly MessageChunk[]): string {
  return chunks.map((c) => c.text).join('');
}

/** Validate that a chunk plan respects the platform limit and is complete. */
export function validateChunks(chunks: readonly MessageChunk[], platform: string): boolean {
  const limit = PLATFORM_MESSAGE_LIMITS[platform] ?? Number.POSITIVE_INFINITY;
  if (chunks.length === 0) return false;
  return chunks.every((c, i) => c.text.length <= limit && c.text.length > 0 && c.index === i && c.total === chunks.length);
}
