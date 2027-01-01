/** Tests for typed JSON parsing and JSONL handling. */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseJson, parseJsonAs, parseAs, parseJsonl, toJsonLine, safeStringify } from '../../src/core/utils/json.js';
import { ValidationError } from '../../src/core/errors/index.js';

describe('parseJson', () => {
  it('parses valid JSON and throws ValidationError on garbage', () => {
    expect(parseJson('{"a":1}')).toEqual({ a: 1 });
    expect(() => parseJson('{oops')).toThrow(ValidationError);
    expect(() => parseJson('{oops')).toThrow(/invalid JSON/);
  });
});

describe('parseJsonAs', () => {
  const S = z.object({ n: z.number().int(), tag: z.string().default('x') });

  it('validates and applies defaults', () => {
    const v = parseJsonAs('{"n":1}', S);
    expect(v).toEqual({ n: 1, tag: 'x' });
  });

  it('reports issue paths in the error message', () => {
    try {
      parseJsonAs('{"n":"one"}', S);
      throw new Error('unreachable');
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ValidationError).message).toContain('n');
    }
  });
});

describe('parseAs', () => {
  it('validates plain objects', () => {
    expect(parseAs({ a: 1 }, z.object({ a: z.number() }))).toEqual({ a: 1 });
    expect(() => parseAs({}, z.object({ a: z.number() }))).toThrow(ValidationError);
  });
});

describe('parseJsonl', () => {
  it('skips blanks and reports per-line errors', () => {
    const text = '{"a":1}\n\nbroken\n{"a":2}\n';
    const lines = parseJsonl(text);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({ ok: true, value: { a: 1 } });
    expect(lines[1]!.ok).toBe(false);
    expect(lines[1]!.line).toBe(3);
    expect(lines[2]).toMatchObject({ ok: true, value: { a: 2 } });
  });
});

describe('toJsonLine / safeStringify', () => {
  it('serializes single-line records', () => {
    expect(toJsonLine({ a: 1 })).toBe('{"a":1}');
    expect(toJsonLine({ a: 1 })).not.toContain('\n');
  });

  it('safeStringify falls back on circular structures', () => {
    const circular: Record<string, unknown> = { b: 1 };
    circular.self = circular;
    expect(safeStringify(circular)).toBe('"[unserializable]"');
    expect(safeStringify({ a: 1 })).toBe('{"a":1}');
  });
});
