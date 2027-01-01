import { describe, expect, it } from 'vitest';

import { ComplianceError } from './errors';
import {
  maskFormatPreserving,
  pseudonymize,
  pseudonymizeEmail,
  redactSpansPreservingFormat,
  subjectReference,
} from './privacy';

function expectCode(fn: () => unknown, code: ComplianceError['code']): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ComplianceError);
    expect((error as ComplianceError).code).toBe(code);
    return;
  }
  throw new Error(`expected a ComplianceError with code ${code}`);
}

describe('maskFormatPreserving', () => {
  it('keeps the tail and the separators while preserving the exact length', () => {
    const card = '4111 1111 1111 1111';
    const masked = maskFormatPreserving(card);
    expect(masked).toBe('\u2022\u2022\u2022\u2022 \u2022\u2022\u2022\u2022 \u2022\u2022\u2022\u2022 1111');
    expect(masked).toHaveLength(card.length);
  });

  it('keeps a head budget as well', () => {
    expect(maskFormatPreserving('ABCDEFG', { keepFirst: 2, keepLast: 2 })).toBe('AB\u2022\u2022\u2022FG');
  });

  it('masks the whole value instead of leaking it when the budgets cover it', () => {
    expect(maskFormatPreserving('1234', { keepLast: 4 })).toBe('\u2022\u2022\u2022\u2022');
    expect(maskFormatPreserving('ab', { keepLast: 4 })).toBe('\u2022\u2022');
  });

  it('can mask separators too', () => {
    const masked = maskFormatPreserving('4111 1111 1111 1111', {
      keepLast: 4,
      preserveSeparators: false,
    });
    expect(masked).toBe('\u2022'.repeat(15) + '1111');
  });

  it('preserves UTF-16 length for astral characters', () => {
    const value = '\u{1F4B3}4111';
    const masked = maskFormatPreserving(value, { keepLast: 2 });
    expect(masked).toHaveLength(value.length);
    expect(masked.endsWith('11')).toBe(true);
    expect(masked).not.toContain('\u{1F4B3}');
  });

  it('returns empty and separator-only values untouched', () => {
    expect(maskFormatPreserving('')).toBe('');
    expect(maskFormatPreserving(' - ')).toBe(' - ');
  });

  it('rejects malformed options', () => {
    expectCode(() => maskFormatPreserving('x', { keepLast: -1 }), 'mask-invalid-options');
    expectCode(() => maskFormatPreserving('x', { keepFirst: 1.5 }), 'mask-invalid-options');
    expectCode(() => maskFormatPreserving('x', { maskChar: '**' }), 'mask-invalid-options');
    expectCode(() => maskFormatPreserving('x', { maskChar: '' }), 'mask-invalid-options');
  });
});

describe('redactSpansPreservingFormat', () => {
  it('masks pre-detected spans in one pass', () => {
    const text = 'card 4111 1111 1111 1111 ok';
    const out = redactSpansPreservingFormat(text, [{ start: 5, end: 24 }]);
    expect(out).toBe('card \u2022\u2022\u2022\u2022 \u2022\u2022\u2022\u2022 \u2022\u2022\u2022\u2022 1111 ok');
    expect(out).toHaveLength(text.length);
  });

  it('accepts spans that carry extra detector fields', () => {
    const span = { start: 0, end: 5, category: 'email', confidence: 0.9 };
    expect(redactSpansPreservingFormat('abcde rest', [span], { keepLast: 0 })).toBe(
      '\u2022\u2022\u2022\u2022\u2022 rest',
    );
  });

  it('rejects overlapping, unsorted or out-of-bounds spans', () => {
    expectCode(
      () => redactSpansPreservingFormat('abcdef', [{ start: 0, end: 4 }, { start: 3, end: 5 }]),
      'mask-invalid-spans',
    );
    expectCode(
      () => redactSpansPreservingFormat('abcdef', [{ start: 4, end: 5 }, { start: 1, end: 2 }]),
      'mask-invalid-spans',
    );
    expectCode(() => redactSpansPreservingFormat('abcdef', [{ start: 0, end: 99 }]), 'mask-invalid-spans');
    expectCode(() => redactSpansPreservingFormat('abcdef', [{ start: 2, end: 2 }]), 'mask-invalid-spans');
    expectCode(() => redactSpansPreservingFormat('abcdef', [{ start: -1, end: 2 }]), 'mask-invalid-spans');
  });
});

describe('pseudonymize', () => {
  const key = 'test-key-0123456789';

  it('is deterministic for the same key, domain and value', () => {
    expect(pseudonymize('alice@example.com', key)).toBe(pseudonymize('alice@example.com', key));
    expect(pseudonymize('alice@example.com', key)).not.toContain('alice');
  });

  it('changes with the key and with the domain', () => {
    expect(pseudonymize('alice', key)).not.toBe(pseudonymize('alice', 'another-key'));
    expect(pseudonymize('alice', key, { domain: 'workflow-a' })).not.toBe(
      pseudonymize('alice', key, { domain: 'workflow-b' }),
    );
  });

  it('honours case folding, prefixes, encodings and lengths', () => {
    expect(pseudonymize('ALICE', key, { caseInsensitive: true })).toBe(
      pseudonymize('alice', key, { caseInsensitive: true }),
    );
    expect(pseudonymize('ALICE', key)).not.toBe(pseudonymize('alice', key));
    expect(pseudonymize('alice', key, { prefix: 'user' })).toMatch(/^user-[0-9a-f]{16}$/);
    expect(pseudonymize('alice', key, { encoding: 'base64url', length: 20 })).toMatch(/^[A-Za-z0-9_-]{20}$/);
    expect(pseudonymize('alice', key, { length: 8 })).toHaveLength(8);
  });

  it('accepts a byte key', () => {
    const bytes = new TextEncoder().encode(key);
    expect(pseudonymize('alice', bytes)).toBe(pseudonymize('alice', key));
  });

  it('rejects empty or out-of-range inputs', () => {
    expectCode(() => pseudonymize('', key), 'pseudonym-invalid-input');
    expectCode(() => pseudonymize('alice', ''), 'pseudonym-invalid-input');
    expectCode(() => pseudonymize('alice', new Uint8Array()), 'pseudonym-invalid-input');
    expectCode(() => pseudonymize('alice', key, { length: 7 }), 'pseudonym-invalid-input');
    expectCode(() => pseudonymize('alice', key, { length: 65 }), 'pseudonym-invalid-input');
    expectCode(() => pseudonymize('alice', key, { domain: '' }), 'pseudonym-invalid-input');
    expectCode(() => pseudonymize('alice', key, { domain: 'a\u0000b' }), 'pseudonym-invalid-input');
    expectCode(() => pseudonymize('alice', key, { prefix: '' }), 'pseudonym-invalid-input');
    expectCode(
      () => pseudonymize('alice', key, { encoding: 'utf8' as never }),
      'pseudonym-invalid-input',
    );
  });
});

describe('pseudonymizeEmail', () => {
  const key = 'test-key-0123456789';

  it('replaces the local part and the domain by default', () => {
    const masked = pseudonymizeEmail('Alice@Example.com', key);
    expect(masked).toMatch(/^user-[0-9a-f]{16}@redacted\.invalid$/);
    expect(masked).not.toContain('Alice');
    expect(masked).not.toContain('Example');
  });

  it('is stable across local-part casing', () => {
    expect(pseudonymizeEmail('Alice@Example.com', key)).toBe(pseudonymizeEmail('alice@other.org', key));
  });

  it('can keep the domain or substitute another one', () => {
    expect(pseudonymizeEmail('alice@example.com', key, { keepDomain: true })).toMatch(/@example\.com$/);
    expect(pseudonymizeEmail('alice@example.com', key, { replacementDomain: 'anon.test' })).toMatch(
      /@anon\.test$/,
    );
  });

  it('rejects strings that are not email addresses', () => {
    expectCode(() => pseudonymizeEmail('nope', key), 'pseudonym-invalid-input');
    expectCode(() => pseudonymizeEmail('@example.com', key), 'pseudonym-invalid-input');
    expectCode(() => pseudonymizeEmail('alice@', key), 'pseudonym-invalid-input');
  });
});

describe('subjectReference', () => {
  const key = 'test-key-0123456789';

  it('derives a stable opaque reference that never carries the subject id', () => {
    const ref = subjectReference('customer-42', key);
    expect(ref).toMatch(/^subj-[0-9a-f]{24}$/);
    expect(ref).toBe(subjectReference('customer-42', key));
    expect(ref).not.toContain('customer-42');
    expect(ref).not.toBe(subjectReference('customer-43', key));
    expect(ref).not.toBe(subjectReference('customer-42', 'another-key'));
  });
});
