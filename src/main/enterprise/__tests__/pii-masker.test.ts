/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/pii-masker.test.ts
 *
 * Part of the platform test suite. Runs with 'node --test dist/__tests__/'.
 */

import { test } from 'vitest';
import * as assert from 'node:assert/strict';

import {
  PiiMasker, DETECTORS, luhnValid, ibanValid,
  DEFAULT_RESIDENCY_POLICIES, modelResidencyOk, ErasureRegistry,
} from '../security/pii/masker.js';

test('detector corpus: emails are hash-tokenized reversibly', () => {
  const masker = new PiiMasker();
  const result = masker.mask('Contact john.smith@corp.example for details');
  assert.equal(result.countsByFamily.email, 1);
  assert.ok(!result.masked.includes('john.smith@corp.example'));
  const surrogate = Object.keys(result.tokenMap)[0];
  assert.ok(surrogate.startsWith('PII_'));
  assert.equal(masker.unmask(result.masked), 'Contact john.smith@corp.example for details');
});

test('SSN masked preserving last 4 only when valid', () => {
  const masker = new PiiMasker();
  const result = masker.mask('SSN on file: 123-45-6789');
  assert.ok(result.masked.includes('****6789'));
  assert.ok(!result.masked.includes('123-45-'));
});

test('invalid SSNs are not masked (no false positives)', () => {
  const masker = new PiiMasker();
  const result = masker.mask('ref number 000-00-0000 in the log');
  assert.equal(result.countsByFamily.ssn, undefined);
});

test('card numbers require Luhn validity', () => {
  assert.equal(luhnValid('4111111111111111'), true);
  assert.equal(luhnValid('4111111111111112'), false);
  const masker = new PiiMasker();
  const result = masker.mask('pay with 4111111111111111');
  assert.ok(result.masked.includes('****1111'));
});

test('IBAN validated with mod-97 before masking', () => {
  assert.equal(ibanValid('DE89370400440532013000'), true);
  assert.equal(ibanValid('DE89370400440532013001'), false);
  const masker = new PiiMasker();
  const result = masker.mask('transfer to DE89370400440532013000');
  assert.ok(result.masked.includes('****3000'));
});

test('JWTs and API keys are fully redacted', () => {
  const masker = new PiiMasker();
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c';
  const result = masker.mask('leaked token ' + jwt);
  assert.ok(result.masked.includes('[CREDENTIAL_REDACTED]'));
});

test('structured JSON masking walks all string values', () => {
  const masker = new PiiMasker();
  const input = { customer: { email: 'a@b.co', name: 'Ann' }, notes: ['call +1 415-555-2671'] };
  const result = masker.maskJson(input);
  assert.ok(!JSON.stringify(result.masked).includes('a@b.co'));
  assert.ok(!JSON.stringify(result.masked).includes('415-555-2671'));
  assert.equal(result.countsByFamily.email, 1);
});

test('vault export/import round-trips across instances', () => {
  const first = new PiiMasker();
  const result = first.mask('mail me at ops@example.com');
  const vault = first.exportVault();
  const second = new PiiMasker();
  second.importVault(vault);
  assert.ok(second.unmask(result.masked).includes('ops@example.com'));
});

test('MRN and PHI classes are detected', () => {
  const masker = new PiiMasker();
  const result = masker.mask('Patient MRN-882911 needs follow-up');
  assert.equal(result.countsByFamily.mrn, 1);
});

test('residency policies gate model regions', () => {
  assert.equal(modelResidencyOk(DEFAULT_RESIDENCY_POLICIES.eu, 'us'), false);
  assert.equal(modelResidencyOk(DEFAULT_RESIDENCY_POLICIES.eu, 'eu'), true);
  assert.equal(modelResidencyOk(DEFAULT_RESIDENCY_POLICIES.any, 'eu'), true);
});

test('erasure registry tracks and erases stored personal data', async () => {
  const registry = new ErasureRegistry();
  registry.register('subject-1', { store: 'transcript', locator: 't-1', dataClasses: ['pii'], storedAtMs: 1, aad: 'a' });
  registry.register('subject-1', { store: 'memory-cache', locator: 'm-1', dataClasses: ['pii'], storedAtMs: 2, aad: 'b' });
  const erased: string[] = [];
  const count = await registry.erase('subject-1', async (location) => { erased.push(location.locator); return true; });
  assert.equal(count, 2);
  assert.deepEqual(erased, ['t-1', 'm-1']);
  assert.deepEqual(registry.inventory('subject-1')['subject-1'], []);
});

test('detector registry covers the required families', () => {
  const families = new Set(DETECTORS.map((d) => d.family));
  for (const required of ['email', 'phone', 'ssn', 'iban', 'card', 'mrn', 'credential']) {
    assert.ok(families.has(required), 'missing family: ' + required);
  }
});
