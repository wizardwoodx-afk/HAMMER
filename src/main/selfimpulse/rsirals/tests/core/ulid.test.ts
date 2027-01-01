/** Tests for ULID id generation (monotonic ordering + decoding). */
import { describe, expect, it } from 'vitest';
import { ulid, isUlid, ulidTimestamp } from '../../src/core/ids/ulid.js';
import { uuidv7, isUuidv7 } from '../../src/core/utils/uuidv7.js';

describe('ulid', () => {
  it('generates 26-char Crockford ids', () => {
    const id = ulid();
    expect(id).toHaveLength(26);
    expect(isUlid(id)).toBe(true);
  });

  it('sorts monotonically across time', () => {
    let t = 1_700_000_000_000;
    const ids: string[] = [];
    for (let i = 0; i < 100; i++) {
      ids.push(ulid(() => t));
      t += 1;
    }
    const sorted = [...ids].sort();
    expect(ids).toEqual(sorted);
  });

  it('is monotonic within the same millisecond', () => {
    let count = 0;
    const ids = Array.from({ length: 50 }, () => ulid(() => 1234 + (count++ === 0 ? 0 : 0)));
    for (let i = 1; i < ids.length; i++) {
      expect(ids[i]! > ids[i - 1]!).toBe(true);
    }
  });

  it('decodes the encoded timestamp', () => {
    const t = 1_700_000_123_456;
    const id = ulid(() => t);
    expect(ulidTimestamp(id)).toBe(t);
  });

  it('rejects malformed ids', () => {
    expect(isUlid('')).toBe(false);
    expect(isUlid('hello-world-yes-not-ulid-123')).toBe(false);
    expect(isUlid('0'.repeat(26))).toBe(true);
    expect(isUlid('I'.repeat(26))).toBe(false); // I not in alphabet
    expect(() => ulidTimestamp('bad')).toThrow(/not a ULID/);
  });
});

describe('uuidv7', () => {
  it('emits RFC 9562 layout that its own validator accepts', () => {
    // Many draws: with the version/variant nibbles misplaced, most fail.
    for (let i = 0; i < 200; i++) {
      const id = uuidv7();
      expect(isUuidv7(id), id).toBe(true);
      // version nibble is the first char of the third group, variant the first of the fourth
      expect(id[14]).toBe('7');
      expect(['8', '9', 'a', 'b']).toContain(id[19]);
    }
  });

  it('encodes the timestamp in the first 48 bits (k-sortable)', () => {
    const a = uuidv7(() => 1_700_000_000_000);
    const b = uuidv7(() => 1_700_000_001_000);
    expect(a.slice(0, 13)).toBe('018bcfe5-6800');
    expect(b.slice(0, 13)).toBe('018bcfe5-6be8');
    expect(a < b).toBe(true);
    expect(uuidv7(() => 1_700_000_000_000).slice(0, 13)).toBe(a.slice(0, 13));
  });
});
