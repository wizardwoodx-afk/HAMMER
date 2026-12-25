/** Tests for canonical JSON + crypto helpers. */
import { describe, expect, it } from 'vitest';
import { canonicalize, canonicalHash } from '../../src/core/utils/canonical.js';
import { sha256, sha256Short, hmacSha256, safeEqual, randomHex, fromHex, toHex } from '../../src/core/utils/crypto.js';

describe('canonicalize', () => {
  it('sorts object keys deterministically', () => {
    expect(canonicalize({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });

  it('equal objects in any key order hash equal', () => {
    const h = (v: unknown) => canonicalHash(v, sha256);
    expect(h({ x: [1, { y: 'z' }], n: 3 })).toBe(h({ n: 3, x: [1, { y: 'z' }] }));
  });

  it('normalizes -0 and rejects non-finite numbers', () => {
    expect(canonicalize(-0)).toBe('0');
    expect(() => canonicalize(NaN)).toThrow(TypeError);
    expect(() => canonicalize(Infinity)).toThrow(TypeError);
  });

  it('rejects non-JSON values', () => {
    expect(() => canonicalize(undefined)).toThrow(TypeError);
    expect(() => canonicalize(() => 1)).toThrow(TypeError);
    expect(() => canonicalize(1n)).toThrow(TypeError);
  });

  it('handles nesting and arrays', () => {
    expect(canonicalize([3, { z: null, a: true }])).toBe('[3,{"a":true,"z":null}]');
  });
});

describe('crypto', () => {
  it('sha256 is deterministic hex', () => {
    const h = sha256('abc');
    expect(h).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256('abc')).toBe(h);
  });

  it('sha256Short truncates', () => {
    expect(sha256Short('abc', 4)).toHaveLength(8);
    expect(sha256Short('abc', 4)).toBe(sha256('abc').slice(0, 8));
  });

  it('hmac differs from plain hash and is keyed', () => {
    expect(hmacSha256('k1', 'data')).not.toBe(hmacSha256('k2', 'data'));
    expect(hmacSha256('k', 'data')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('safeEqual compares in constant fashion', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });

  it('randomHex + hex codecs round-trip', () => {
    const h = randomHex(16);
    expect(h).toHaveLength(32);
    expect(toHex(fromHex(h))).toBe(h);
  });
});
