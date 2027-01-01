/** Message chunking: platform limits, structural break preference, exactness,
 * fence rebalancing, continuation markers and mention-safe hard cuts. */
import { describe, expect, it } from 'vitest';
import {
  PLATFORM_MESSAGE_LIMITS,
  chunkText,
  joinChunks,
  messageLimitFor,
  planChunks,
  validateChunks,
  type MessageChunk,
} from '../../../src/connectors/core/message-mapping/chunking.js';
import { ValidationError } from '../../../src/core/errors/index.js';

describe('platform limits', () => {
  it('carries the documented hard limits per platform', () => {
    expect(PLATFORM_MESSAGE_LIMITS['telegram']).toBe(4096);
    expect(PLATFORM_MESSAGE_LIMITS['discord']).toBe(2000);
    expect(PLATFORM_MESSAGE_LIMITS['slack']).toBe(4000);
    expect(PLATFORM_MESSAGE_LIMITS['whatsapp']).toBe(65536);
    expect(PLATFORM_MESSAGE_LIMITS['matrix']).toBe(32768);
    expect(PLATFORM_MESSAGE_LIMITS['teams']).toBe(16384);
  });

  it('messageLimitFor throws for unknown platforms', () => {
    expect(messageLimitFor('telegram')).toBe(4096);
    expect(() => messageLimitFor('icq')).toThrow(ValidationError);
  });
});

describe('chunkText', () => {
  it('returns a single chunk when under the limit', () => {
    const chunks = chunkText('short text', { maxChars: 100 });
    expect(chunks).toEqual([{ text: 'short text', index: 0, total: 1 }]);
  });

  it('never exceeds maxChars on any chunk (exactness contract)', () => {
    const texts = [
      'a'.repeat(10_000),
      Array.from({ length: 400 }, (_, i) => `paragraph ${i} ${'x'.repeat(20)}`).join('\n\n'),
      Array.from({ length: 2_000 }, (_, i) => `line ${i}`).join('\n'),
      `${'wo'.repeat(3_000)}rd ${'unbreakable'.repeat(500)}`,
      'word '.repeat(2_000).trim(),
    ];
    for (const text of texts) {
      for (const maxChars of [50, 200, 2000, 4096]) {
        const chunks = chunkText(text, { maxChars });
        for (const c of chunks) {
          expect(c.text.length, `maxChars=${maxChars}`).toBeLessThanOrEqual(maxChars);
        }
        // exactness: with defaults, reassembly is byte-identical
        expect(joinChunks(chunks)).toBe(text);
        // bookkeeping
        expect(chunks.map((c) => c.index)).toEqual(chunks.map((_, i) => i));
        expect(chunks[0]!.total).toBe(chunks.length);
        for (const c of chunks) expect(c.total).toBe(chunks.length);
      }
    }
  });

  it('prefers paragraph boundaries, then line boundaries, then sentences, then words', () => {
    const paras = `${'a'.repeat(50)}\n\n${'b'.repeat(50)}`;
    expect(chunkText(paras, { maxChars: 60 }).map((c) => c.text.trim())).toEqual(['a'.repeat(50), 'b'.repeat(50)]);

    const lines = `${'a'.repeat(30)}\n${'b'.repeat(30)}`;
    expect(chunkText(lines, { maxChars: 40 }).map((c) => c.text)).toEqual([`${'a'.repeat(30)}\n`, 'b'.repeat(30)]);

    const sentences = 'First sentence here. Second sentence follows. Third one ends.';
    const chunks = chunkText(sentences, { maxChars: 30 });
    expect(joinChunks(chunks)).toBe(sentences);
    // the cut lands after the sentence terminator + following whitespace
    expect(chunks[0]!.text.endsWith('. ')).toBe(true);

    const words = 'alpha beta gamma delta epsilon zeta';
    expect(chunkText(words, { maxChars: 17 }).map((c) => c.text)).toEqual(['alpha beta ', 'gamma delta ', 'epsilon zeta']);
  });

  it('hard-cuts unbreakable runs at exactly the budget', () => {
    const chunks = chunkText('x'.repeat(205), { maxChars: 100 });
    // budget = maxChars - reserve(5) = 95
    expect(chunks.map((c) => c.text.length)).toEqual([95, 95, 15]);
    expect(joinChunks(chunks)).toBe('x'.repeat(205));
  });

  it('never splits a mention token on hard cuts', () => {
    // 90 chars of filler, then a long mention, then filler: the mention must
    // land whole in exactly one chunk.
    const text = `${'f'.repeat(90)} <@UVERYLONGID1234567890> ${'t'.repeat(90)}`;
    const chunks = chunkText(text, { maxChars: 100 });
    const whole = chunks.some((c) => c.text.includes('<@UVERYLONGID1234567890>'));
    expect(whole).toBe(true);
    for (const c of chunks) {
      expect(c.text).not.toMatch(/<@UVERYLONGID1$/);
      expect(c.text).not.toMatch(/^234567890>/);
    }
    expect(joinChunks(chunks)).toBe(text);
  });

  it('balances open code fences so each chunk is standalone', () => {
    const code = '```ts\nconst a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\n```';
    const chunks = chunkText(code, { maxChars: 22, balanceFences: true });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      const fences = c.text.split('\n').filter((l) => l.trimStart().startsWith('```')).length;
      expect(fences % 2).toBe(0); // every chunk opens AND closes its fences
    }
  });

  it('applies ellipsis continuation markers to non-final chunks only', () => {
    const text = Array.from({ length: 10 }, (_, i) => `sentence number ${i} with padding words.`).join(' ');
    const chunks = chunkText(text, { maxChars: 60, marker: 'ellipsis' });
    expect(chunks.length).toBeGreaterThan(1);
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      expect(chunks[i]!.text.endsWith('…'), `chunk ${i}`).toBe(!isLast);
      expect(chunks[i]!.text.length).toBeLessThanOrEqual(60);
    }
  });

  it('clamps degenerate options to safe values', () => {
    // maxChars floors at 1: text longer than one char hard-cuts per character
    expect(chunkText('abc', { maxChars: 0 })).toEqual([
      { text: 'a', index: 0, total: 3 },
      { text: 'b', index: 1, total: 3 },
      { text: 'c', index: 2, total: 3 },
    ]);
    const chunks = chunkText('abcdef', { maxChars: 1 });
    expect(chunks.map((c) => c.text)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(joinChunks(chunks)).toBe('abcdef');
  });
});

describe('planChunks', () => {
  it('plans per-platform limits and flags chunked sends', () => {
    const short = planChunks('hello', 'telegram');
    expect(short.chunked).toBe(false);
    expect(short.chunks).toHaveLength(1);
    expect(short.maxChars).toBe(4096);

    const long = planChunks(`${'y'.repeat(4_100)} tail`, 'telegram');
    expect(long.chunked).toBe(true);
    expect(long.chunks[0]!.text.length).toBeLessThanOrEqual(4096);
    expect(long.chunks.every((c) => c.text.length <= 4096)).toBe(true);
  });

  it('honors overrides for tests + platforms with softer limits', () => {
    const plan = planChunks('aaa bbb ccc ddd', 'unknown-platform', { maxChars: 10 });
    expect(plan.maxChars).toBe(10);
    expect(plan.chunked).toBe(true);
    // budget = 10 - reserve(5) = 5 chars → word-boundary cuts each time
    expect(plan.chunks.map((c) => c.text)).toEqual(['aaa ', 'bbb ', 'ccc ', 'ddd']);
  });
});

describe('validateChunks', () => {
  it('accepts a coherent plan', () => {
    const chunks: MessageChunk[] = [
      { text: 'one', index: 0, total: 2 },
      { text: 'two', index: 1, total: 2 },
    ];
    expect(validateChunks(chunks, 'discord')).toBe(true);
  });

  it('rejects over-limit, empty, or mis-indexed plans', () => {
    expect(validateChunks([{ text: 'a'.repeat(2_001), index: 0, total: 1 }], 'discord')).toBe(false);
    expect(validateChunks([], 'discord')).toBe(false);
    expect(validateChunks([{ text: '', index: 0, total: 1 }], 'discord')).toBe(false);
    expect(
      validateChunks(
        [
          { text: 'a', index: 1, total: 2 },
          { text: 'b', index: 0, total: 2 },
        ],
        'discord',
      ),
    ).toBe(false);
    expect(validateChunks([{ text: 'a', index: 0, total: 2 }], 'discord')).toBe(false);
  });

  it('unknown platforms have no registered limit (size unchecked, structure still checked)', () => {
    expect(validateChunks([{ text: 'x'.repeat(99_999), index: 0, total: 1 }], 'nope')).toBe(true);
  });

  it('end-to-end: chunked telegram payloads all validate', () => {
    const story = Array.from({ length: 200 }, (_, i) => `Chapter ${i}: ${'word '.repeat(30)}`).join('\n\n');
    const plan = planChunks(story, 'telegram');
    expect(plan.chunked).toBe(true);
    expect(validateChunks(plan.chunks, 'telegram')).toBe(true);
  });
});
