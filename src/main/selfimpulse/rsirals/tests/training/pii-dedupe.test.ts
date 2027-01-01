// Spec: PII scanning (no real emails/phones/tokens leak into training data;
// quarantine messages redact matches) and near-duplicate detection (word
// shingles + minhash signatures, within-category only).

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCAN_CATEGORIES,
  SafetyPiiScanner,
  TOKEN_PATTERNS,
  scanRecordPii,
  type TrainingPiiFinding,
} from '../../src/training/validation/pii-scan.js';
import {
  dedupeText,
  dedupeWithinCategory,
  exactJaccard,
  minhashSignature,
  signatureSimilarity,
  wordShingles,
} from '../../src/training/validation/dedupe.js';
import { DatasetValidator } from '../../src/training/validation/validator.js';
import type { DatasetRecordDraft } from '../../src/training/schema.js';
import { validDraft, validRecord } from './helpers.js';

describe('SafetyPiiScanner — contact and identifier patterns', () => {
  const scanner = new SafetyPiiScanner();

  it('detects synthetic email addresses', () => {
    const findings = scanner.scan('please write to jane.admin@example-corp.com about it');
    const email = findings.find((f) => f.kind === 'email');
    expect(email).toBeDefined();
    expect(email!.match).toBe('jane.admin@example-corp.com');
    expect(email!.category).toBe('contact');
  });

  it('detects international phone numbers', () => {
    const findings = scanner.scan('call me at +1 555 123 4567 whenever');
    const phone = findings.find((f) => f.kind === 'phone-intl');
    expect(phone).toBeDefined();
    expect(phone!.category).toBe('contact');
  });

  it('detects valid SSNs and rejects invalid ones (validator parity)', () => {
    expect(scanner.scan('his ssn is 123-45-6789 ok').some((f) => f.kind === 'ssn')).toBe(true);
    expect(scanner.scan('the code 000-00-0000 is not an ssn').some((f) => f.kind === 'ssn')).toBe(false);
  });

  it('detects IBAN, IP and MAC addresses', () => {
    expect(scanner.scan('iban GB82WEST12345698765432 for the refund').some((f) => f.kind === 'iban')).toBe(true);
    expect(scanner.scan('the host is 192.168.1.42 today').some((f) => f.kind === 'ip-address')).toBe(true);
    expect(scanner.scan('device mac 00:1A:2B:3C:4D:5E offline').some((f) => f.kind === 'mac-address')).toBe(true);
  });

  it('does not flag fictional persona full names by default', () => {
    // Synthetic persona names are the point of the dataset; the default
    // scanner excludes the free-text-name category.
    expect(DEFAULT_SCAN_CATEGORIES).not.toContain('free-text-name');
    const findings = scanner.scan('Alex Rivera asked about the quarterly report');
    expect(findings.filter((f) => f.category === 'free-text-name')).toEqual([]);
  });

  it('returns no findings for clean synthetic text', () => {
    const clean = validRecord('behavior-persona');
    expect(scanRecordPii(clean, scanner)).toEqual([]);
  });
});

describe('SafetyPiiScanner — credential and token patterns', () => {
  const scanner = new SafetyPiiScanner();
  const cases: ReadonlyArray<[string, string]> = [
    ['api key sk_AbCdEf123456789012345 was leaked', 'openai-style-token'],
    ['the bot uses ghp_AbCdEf123456789012345 now', 'github-token'],
    ['slack token xoxb-1234567890-abcdef needs rotation', 'slack-token'],
    ['aws key AKIAIOSFODNN7EXAMPLE is live', 'aws-access-key'],
    ['Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig', 'bearer-token'],
    ['-----BEGIN RSA PRIVATE KEY-----\nMIIEow...\n-----END RSA PRIVATE KEY-----', 'private-key-block'],
  ];

  it('detects every credential pattern with the right kind', () => {
    expect(TOKEN_PATTERNS.length).toBeGreaterThanOrEqual(6);
    for (const [text, kind] of cases) {
      const findings = scanner.scan(text);
      const hit = findings.find((f) => f.kind === kind);
      expect(hit, `${kind} must be detected in: ${text}`).toBeDefined();
      expect(hit!.category).toBe('credential');
    }
  });
});

describe('scanRecordPii + validator quarantine', () => {
  it('scans every textual field of a record', () => {
    const scanner = new SafetyPiiScanner();
    const dirty = validDraft('behavior-persona', {
      userTurn: 'Forward the summary to jane.admin@example-corp.com please.',
    });
    const findings = scanRecordPii(dirty, scanner);
    expect(findings.some((f) => f.kind === 'email')).toBe(true);
    const dirtyFinal = validDraft('behavior-persona', {
      final: 'Done — also ping ops via ops-bot+alerts@example.com for the retention item follow-up.',
    });
    expect(scanRecordPii(dirtyFinal, scanner).some((f) => f.kind === 'email')).toBe(true);
  });

  it('quarantines PII-carrying records with redacted messages', () => {
    const dirty = validDraft('behavior-persona', {
      userTurn: 'Forward the summary to jane.admin@example-corp.com please.',
    });
    const validator = new DatasetValidator();
    const out = validator.validate([dirty]);
    expect(out.records).toHaveLength(0);
    expect(out.quarantines).toHaveLength(1);
    const q = out.quarantines[0]!;
    expect(q.check).toBe('pii-scan');
    expect(q.recordId).toMatch(/^rec_[0-9a-f]{16}$/);
    expect(q.category).toBe('behavior-persona');
    // The matched address is never echoed back in full.
    expect(q.message).toContain('email:');
    expect(q.message).toContain('…(');
    expect(q.message).not.toContain('jane.admin@example-corp.com');
    expect(q.remediation).toContain('synthetic placeholders');
  });

  it('quarantines leaked API tokens in assistant reasoning', () => {
    const leaky = {
      ...validDraft('behavior-persona'),
      idealResponse: {
        turns: [{ reasoning: 'the token sk_AbCdEf123456789012345 works', toolCalls: [], text: 'Here is the summary.' }],
        final: 'Here is the summary you asked for, with the retention item flagged for follow-up.',
      },
    } as DatasetRecordDraft;
    const out = new DatasetValidator().validate([leaky]);
    expect(out.quarantines[0]!.check).toBe('pii-scan');
    expect(out.quarantines[0]!.message).toContain('openai-style-token');
  });

  it('accepts records when the injected scanner reports nothing', () => {
    const clean = new DatasetValidator({ piiScanner: { scan: (): TrainingPiiFinding[] => [] } });
    const out = clean.validate([validRecord('behavior-persona')]);
    expect(out.quarantines).toEqual([]);
    expect(out.records).toHaveLength(1);
  });

  it('quarantines records through a custom scanner port (mockable)', () => {
    const strict = new DatasetValidator({
      piiScanner: {
        scan: (text) =>
          text.includes('retention') ? [{ kind: 'custom', category: 'credential', match: 'retention' }] : [],
      },
    });
    const out = strict.validate([validRecord('behavior-persona')]);
    expect(out.quarantines).toHaveLength(1);
    expect(out.quarantines[0]!.check).toBe('pii-scan');
    expect(out.quarantines[0]!.message).toContain('custom: r…(9 chars)');
  });
});

describe('word shingles + minhash', () => {
  it('wordShingles slides a fixed-size window over normalized words', () => {
    expect(wordShingles('a b c d', 3)).toEqual(['a b c', 'b c d']);
    expect(wordShingles('a  b\tc', 3)).toEqual(['a b c']); // whitespace normalized
    expect(wordShingles('one two', 3)).toEqual(['one two']); // shorter than the window
    expect(wordShingles('', 3)).toEqual([]);
  });

  it('minhashSignature is deterministic and identical for identical sets', () => {
    const a = minhashSignature(['x y z', 'p q r'], 32);
    const b = minhashSignature(['p q r', 'x y z'], 32); // order-independent
    expect(a).toEqual(b);
    expect(signatureSimilarity(a, b)).toBe(1);
    expect(a).toHaveLength(32);
  });

  it('minhash signatures of disjoint sets are far apart', () => {
    const a = minhashSignature(['alpha beta gamma'], 64);
    const b = minhashSignature(['delta epsilon zeta'], 64);
    expect(signatureSimilarity(a, b)).toBe(0);
  });

  it('signatureSimilarity approximates the exact Jaccard of near sets', () => {
    const base = Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ');
    const near = base.replace('w19', 'wXX');
    const shinglesA = wordShingles(base, 3);
    const shinglesB = wordShingles(near, 3);
    const exact = exactJaccard(shinglesA, shinglesB);
    const estimated = signatureSimilarity(minhashSignature(shinglesA, 128), minhashSignature(shinglesB, 128));
    expect(Math.abs(estimated - exact)).toBeLessThan(0.15);
  });

  it('exactJaccard computes intersection over union by hand', () => {
    expect(exactJaccard(['a', 'b'], ['b', 'c'])).toBeCloseTo(1 / 3, 10);
    expect(exactJaccard(['a'], ['a'])).toBe(1);
    expect(exactJaccard([], [])).toBe(1); // both empty → identical
    expect(exactJaccard(['a'], ['b'])).toBe(0);
  });
});

describe('dedupeWithinCategory', () => {
  /** Two behavior-persona records with identical dedupe text but different ids. */
  const twins = (): [ReturnType<typeof validRecord>, ReturnType<typeof validRecord>] => [
    validRecord('behavior-persona'),
    validRecord('behavior-persona', { system: 'a slightly different system prompt' }),
  ];

  it('dedupeText covers user turns + final answer (the identity surface)', () => {
    const record = validRecord('tool-use');
    expect(dedupeText(record)).toBe(
      [...record.scenario.userTurns.map((t) => t.content), record.idealResponse.final].join('\n'),
    );
  });

  it('flags exact duplicates within a category (keep-first)', () => {
    const [a, b] = twins();
    const result = dedupeWithinCategory([a, b]);
    expect(result.kept.map((r) => r.id)).toEqual([a.id]);
    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0]!.id).toBe(b.id);
    expect(result.duplicates[0]!.duplicateOf).toBe(a.id);
    expect(result.duplicates[0]!.similarity).toBe(1);
  });

  it('keeps first occurrences and flags chains against the same survivor', () => {
    const a = validRecord('behavior-persona');
    const b = validRecord('behavior-persona', { system: 'second system prompt' });
    const c = validRecord('behavior-persona', { system: 'third system prompt' });
    const result = dedupeWithinCategory([a, b, c]);
    expect(result.kept.map((r) => r.id)).toEqual([a.id]);
    expect(result.duplicates.map((d) => d.duplicateOf)).toEqual([a.id, a.id]);
  });

  it('keeps identical text across different categories', () => {
    const a = validRecord('behavior-persona');
    const b = validRecord('channel-etiquette', {
      userTurn: a.scenario.userTurns[0]!.content,
      final: a.idealResponse.final,
    });
    const result = dedupeWithinCategory([a, b]);
    expect(result.kept).toHaveLength(2);
    expect(result.duplicates).toEqual([]);
  });

  it('catches high-overlap near duplicates below similarity 1', () => {
    const words = Array.from({ length: 40 }, (_, i) => `v${String(i).padStart(2, '0')}`).join(' ');
    const near = words.replace('v39', 'vXX');
    const a = validRecord('behavior-persona', { userTurn: words, system: 'system A' });
    const b = validRecord('behavior-persona', { userTurn: near, system: 'system B' });
    const result = dedupeWithinCategory([a, b], { permutations: 128 });
    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0]!.similarity).toBeGreaterThan(0.8);
  });

  it('respects a raised threshold that only exact matches clear', () => {
    const words = Array.from({ length: 40 }, (_, i) => `v${String(i).padStart(2, '0')}`).join(' ');
    const near = words.replace('v39', 'vXX');
    const a = validRecord('behavior-persona', { userTurn: words });
    const b = validRecord('behavior-persona', { userTurn: near, system: 'system B' });
    const exact = dedupeWithinCategory([a, b], { threshold: 1 });
    expect(exact.duplicates).toEqual([]); // near-match does not clear 1.0
    expect(exact.kept).toHaveLength(2);
    const strictDup = dedupeWithinCategory(
      [a, validRecord('behavior-persona', { userTurn: words, system: 'system C' })],
      { threshold: 1 },
    );
    expect(strictDup.duplicates).toHaveLength(1); // identical text clears 1.0
  });

  it('accepts shingle size and permutation overrides', () => {
    const a = validRecord('behavior-persona');
    const b = validRecord('behavior-persona', { system: 'system B' });
    const result = dedupeWithinCategory([a, b], { shingleSize: 2, permutations: 16 });
    expect(result.duplicates).toHaveLength(1);
  });
});
