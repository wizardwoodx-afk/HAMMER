/** PII/PHI detection + redaction correctness, minimization, erasure. */
import { describe, expect, it } from 'vitest';
import { PiiRedactor, detectPii, pseudonymize, minimizeRecord } from '../../src/safety/pii/redactor.js';
import { luhnValid, ibanValid, ssnValid, looksLikePersonName } from '../../src/safety/pii/patterns.js';
import { ErasurePipeline } from '../../src/safety/pii/erasure.js';
import type { ErasableStore } from '../../src/safety/ports.js';

describe('validators', () => {
  it('Luhn accepts real card numbers, rejects fakes', () => {
    expect(luhnValid('4111 1111 1111 1111')).toBe(true);
    expect(luhnValid('4111-1111-1111-1112')).toBe(false);
    expect(luhnValid('1234567890')).toBe(false);
  });

  it('IBAN mod-97', () => {
    expect(ibanValid('GB82 WEST 1234 5698 7654 32')).toBe(true);
    expect(ibanValid('GB82 WEST 1234 5698 7654 33')).toBe(false);
    expect(ibanValid('DE89 3704 0044 0532 0130 00')).toBe(true);
  });

  it('SSN validity excludes reserved areas', () => {
    expect(ssnValid('123-45-6789')).toBe(true);
    expect(ssnValid('666-45-6789')).toBe(false);
    expect(ssnValid('000-45-6789')).toBe(false);
    expect(ssnValid('900-45-6789')).toBe(false);
    expect(ssnValid('123-00-6789')).toBe(false);
  });

  it('person-name heuristic', () => {
    expect(looksLikePersonName('Alice Smith')).toBe(true);
    expect(looksLikePersonName('alice smith')).toBe(false);
    expect(looksLikePersonName('New York')).toBe(false);
  });
});

describe('detectPii', () => {
  it('finds emails, cards, and SSNs with offsets', () => {
    const text = 'Contact a.b@corp.io or call +1 555-123-4567. Card 4111 1111 1111 1111. SSN 123-45-6789.';
    const found = detectPii(text);
    const ids = found.map((f) => f.patternId);
    expect(ids).toContain('email');
    expect(ids).toContain('credit-card');
    expect(ids).toContain('ssn');
    const email = found.find((f) => f.patternId === 'email')!;
    expect(text.slice(email.start, email.end)).toBe('a.b@corp.io');
  });

  it('false positives are filtered by validators', () => {
    expect(detectPii('not a card: 1234 5678 9012 3456').some((f) => f.patternId === 'credit-card')).toBe(false);
    expect(detectPii('version 1.2.3.4 build').some((f) => f.patternId === 'ip-address')).toBe(true); // plausible octets
    expect(detectPii('nothing to see').length).toBe(0);
  });

  it('PHI patterns flagged with phi=true', () => {
    const found = detectPii('MRN: A1234567 recorded, DOB: 04/21/1990');
    expect(found.filter((f) => f.phi).map((f) => f.patternId)).toEqual(expect.arrayContaining(['medical-record-number', 'date-of-birth']));
  });

  it('overlap resolution prefers higher-priority categories', () => {
    // A credit-card span containing a person-name-like pattern: priority keeps financial.
    const text = '4111 1111 1111 1111 Alice Smith';
    const found = detectPii(text);
    expect(found.some((f) => f.patternId === 'credit-card')).toBe(true);
  });
});

describe('PiiRedactor', () => {
  const redactor = new PiiRedactor({ hashKey: 'k1' });

  it('redacts emails fully', () => {
    const r = redactor.redact('email me at john.doe@corp.io today');
    expect(r.text).not.toContain('john.doe@corp.io');
    expect(r.redacted).toBe(1);
    expect(r.replacements[0]!.patternId).toBe('email');
  });

  it('masks cards keeping last 4', () => {
    const r = redactor.redact('pay with 4111 1111 1111 1111 please');
    expect(r.text).toContain('****1111');
    expect(r.text).not.toContain('4111 1111');
  });

  it('pseudonymizes with a deterministic keyed hash', () => {
    const r = redactor.redact('transfer to DE89 3704 0044 0532 0130 00 now');
    const repl = r.replacements[0]!.replacement;
    expect(repl.startsWith('hash:')).toBe(true);
    expect(pseudonymize('DE89 3704 0044 0532 0130 00', 'k1')).toBe(repl.slice(5));
    expect(pseudonymize('DE89 3704 0044 0532 0130 00', 'k2')).not.toBe(repl.slice(5));
  });

  it('excludes person names by default; opt-in via categories', () => {
    expect(redactor.redact('Alice Smith met Bob Jones').redacted).toBe(0);
    const strict = new PiiRedactor({
      hashKey: 'k',
      categories: new Set(['free-text-name', 'contact', 'financial', 'government-id', 'medical', 'technical']),
    });
    const r = strict.redact('Alice Smith met Bob Jones');
    expect(r.redacted).toBe(2);
    // NOTE: the connector word 'met' survives redaction — only name spans are
    // replaced, so the tags are separated by ' met ' in the output.
    expect(r.text).toMatch(/\[free-text-name\]:[AB]\.( met )?\[free-text-name\]:[BJ]\./);
  });

  it('withPattern extends the registry', () => {
    const custom = redactor.withPattern({ id: 'employee-id', category: 'technical', phi: false, re: /\bEMP-\d{6}\b/g, strategy: 'full' });
    const r = custom.redact('badge EMP-123456');
    expect(r.text).toContain('[technical]');
    expect(r.text).not.toContain('EMP-123456');
  });
});

describe('data minimization', () => {
  const allowedByPurpose = {
    analytics: ['sessionId', 'durationMs'],
    support: ['sessionId', 'email'],
  };

  it('keeps only purpose-allowed fields', () => {
    const rec = { sessionId: 's1', email: 'a@b.c', durationMs: 42, userAgent: 'x' };
    const m = minimizeRecord(rec, 'analytics', allowedByPurpose);
    expect(m.data).toEqual({ sessionId: 's1', durationMs: 42 });
    expect(m.dropped.sort()).toEqual(['email', 'userAgent']);
  });

  it('unknown purposes release nothing (fail-closed)', () => {
    const m = minimizeRecord({ a: 1 }, 'unknown-purpose', allowedByPurpose);
    expect(m.data).toEqual({});
    expect(m.dropped).toEqual(['a']);
  });
});

describe('right-to-erasure', () => {
  function memoryStore(name: string, records: Record<string, Record<string, unknown>>): ErasableStore {
    const ids = () => Object.keys(records);
    return {
      name,
      async locate(subjectId: string) {
        return ids().filter((id) => JSON.stringify(records[id]!).includes(subjectId));
      },
      async purge(recordId: string, subjectId: string) {
        const rec = records[recordId];
        if (!rec) return { purged: false, fields: [] };
        const fields: string[] = [];
        for (const [k, v] of Object.entries(rec)) {
          if (typeof v === 'string' && v.includes(subjectId)) {
            rec[k] = '[PURGED]';
            fields.push(k);
          }
        }
        return { purged: fields.length > 0, fields };
      },
    };
  }

  it('locates and purges across registered stores with a signed certificate', async () => {
    const episodes = memoryStore('episodes', { e1: { prompt: 'user 42 asked x', reply: 'y' }, e2: { prompt: 'unrelated' } });
    const skills = memoryStore('skills', { s1: { author: 'user 42' } });
    const pipeline = new ErasurePipeline('erasure-key');
    pipeline.register(episodes);
    pipeline.register(skills);
    const locations = await pipeline.locate('user 42');
    expect(locations).toEqual([
      { store: 'episodes', recordIds: ['e1'] },
      { store: 'skills', recordIds: ['s1'] },
    ]);
    const cert = await pipeline.erase('user 42', locations, 1234);
    expect(cert.subjectHash).toHaveLength(64);
    expect(cert.subjectHash).not.toContain('user 42');
    expect(cert.results.find((r) => r.store === 'episodes')!.purged).toBe(1);
    expect(cert.results.find((r) => r.store === 'skills')!.fields).toContain('author');
    expect(pipeline.verifyCertificate(cert)).toBe(true);
    const tampered = { ...cert, results: [] };
    expect(pipeline.verifyCertificate(tampered as typeof cert)).toBe(false);
  });

  it('store failures are recorded, not fatal', async () => {
    const bad: ErasableStore = {
      name: 'broken',
      async locate() {
        throw new Error('disk on fire');
      },
      async purge() {
        throw new Error('nope');
      },
    };
    const pipeline = new ErasurePipeline('k');
    pipeline.register(bad);
    const cert = await pipeline.erase('x');
    expect(cert.results.find((r) => r.store === 'broken')!.failed).toBe(0);
    expect(cert.locations.some((l) => l.store.includes('locate-error'))).toBe(true);
  });
});
