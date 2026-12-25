/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/crypto.test.ts
 *
 * Part of the platform test suite. Runs with 'node --test dist/__tests__/'.
 */

import { test } from 'vitest';
import * as assert from 'node:assert/strict';

import {
  encryptString, decryptString, encryptJson, decryptJson, rewrapEnvelope, reencryptString,
  envelopeIntegrityCheck, buildAad, generateDek, wrapDek, unwrapDek,
} from '../security/crypto/aes256gcm.js';
import { sha256Hex, canonicalJson, hmacSha256Hex, safeEqualHex, hkdfSha256, contentId } from '../security/crypto/hash.js';
import { InProcessKms, DUAL_CONTROL_QUORUM, isRotationDue } from '../security/crypto/key-management.js';
import { E2eEndpoint, E2eSessionRegistry } from '../security/crypto/e2e-channel.js';
import { randomBytes } from 'node:crypto';

test('AES-256-GCM envelope roundtrips UTF-8 content', () => {
  const kek = randomBytes(32);
  const aad = buildAad('tenant-1', 'doc-1', 'workspace-file');
  const envelope = encryptString('_invoice € 4.500,00 — réconciliation_', kek, 'kek-1', aad);
  const decrypted = decryptString(envelope, kek, 'kek-1', aad);
  assert.equal(decrypted, '_invoice € 4.500,00 — réconciliation_');
});

test('envelope rejects ciphertext tampering', () => {
  const kek = randomBytes(32);
  const aad = buildAad('tenant-1', 'doc-1', 'file');
  const envelope = encryptString('secret payload', kek, 'kek-1', aad);
  const tampered = { ...envelope, c: Buffer.from('evil').toString('base64') };
  assert.throws(() => decryptString(tampered, kek, 'kek-1', aad), /auth/i);
});

test('envelope rejects AAD substitution between objects', () => {
  const kek = randomBytes(32);
  const envelope = encryptString('for object A', kek, 'kek-1', buildAad('t', 'A', 'f'));
  assert.throws(() => decryptString(envelope, kek, 'kek-1', buildAad('t', 'B', 'f')), /AAD/i);
});

test('envelope rejects wrong KEK material', () => {
  const kek = randomBytes(32);
  const wrong = randomBytes(32);
  const aad = buildAad('t', 'o', 'p');
  const envelope = encryptString('data', kek, 'k', aad);
  assert.throws(() => decryptString(envelope, wrong, 'k', aad));
});

test('JSON envelopes roundtrip structured data', () => {
  const kek = randomBytes(32);
  const aad = buildAad('t', 'json-1', 'memory-cache');
  const value = { rows: [{ id: 1, note: 'ledger break' }], total: 42 };
  const envelope = encryptJson(value, kek, 'k', aad);
  const back = decryptJson<typeof value>(envelope, kek, 'k', aad);
  assert.deepEqual(back, value);
});

test('DEK wrap/unwrap roundtrip with valid KEK', () => {
  const kek = randomBytes(32);
  const dek = generateDek();
  const wrapped = wrapDek(dek, kek, 'k');
  const unwrapped = unwrapDek(wrapped, kek, 'k');
  assert.deepEqual(Buffer.from(unwrapped), Buffer.from(dek));
});

test('rewrap re-keys the envelope without changing plaintext', () => {
  const oldKek = randomBytes(32);
  const newKek = randomBytes(32);
  const aad = buildAad('t', 'o', 'rotation');
  const envelope = encryptString('rotate me', oldKek, 'old', aad);
  const rewrapped = rewrapEnvelope(envelope, oldKek, 'old', newKek, 'new');
  assert.equal(decryptString(rewrapped, newKek, 'new', aad), 'rotate me');
  assert.equal(envelopeIntegrityCheck(rewrapped).ok, true);
});

test('reencrypt rotates the DEK as well', () => {
  const oldKek = randomBytes(32);
  const newKek = randomBytes(32);
  const aad = buildAad('t', 'o', 'reenc');
  const envelope = encryptString('payload', oldKek, 'old', aad);
  const rotated = reencryptString(envelope, oldKek, 'old', newKek, 'new');
  assert.equal(decryptString(rotated, newKek, 'new', aad), 'payload');
});

test('integrity check rejects truncated envelopes', () => {
  const kek = randomBytes(32);
  const aad = buildAad('t', 'o', 'x');
  const envelope = encryptString('x', kek, 'k', aad);
  assert.equal(envelopeIntegrityCheck({ ...envelope, c: '' }).ok, false);
  assert.equal(envelopeIntegrityCheck({ ...envelope, n: Buffer.alloc(4).toString('base64') }).ok, false);
});

test('sha256 is deterministic and content ids are stable', () => {
  assert.equal(sha256Hex('abc'), sha256Hex('abc'));
  assert.notEqual(sha256Hex('abc'), sha256Hex('abd'));
  assert.equal(contentId('report-1'), contentId('report-1'));
});

test('canonicalJson sorts keys and is stable', () => {
  const a = canonicalJson({ b: 1, a: { d: 2, c: [3, 2, 1] } });
  const b = canonicalJson({ a: { c: [3, 2, 1], d: 2 }, b: 1 });
  assert.equal(a, b);
});

test('hmac and safeEqual behave', () => {
  const key = randomBytes(32);
  const mac = hmacSha256Hex(key, 'msg');
  assert.equal(mac, hmacSha256Hex(key, 'msg'));
  assert.equal(safeEqualHex(mac, mac), true);
  /* tamper the last nibble with a value it cannot already hold: a hex digest
     may itself end in 'f', and then the "tampered" string would be identical */
  const tampered = mac.slice(0, -1) + (mac.endsWith('f') ? 'e' : 'f');
  assert.equal(safeEqualHex(mac, tampered), false);
});

test('hkdf derives deterministic output', () => {
  const out1 = hkdfSha256(Buffer.from('ikm'), Buffer.from('salt'), 'info', 32);
  const out2 = hkdfSha256(Buffer.from('ikm'), Buffer.from('salt'), 'info', 32);
  assert.equal(out1.length, 32);
  assert.deepEqual(Buffer.from(out1), Buffer.from(out2));
});

test('KMS enforces dual-control quorum', async () => {
  const events: Array<{ event: string }> = [];
  const audit = { events, record(event: string) { events.push({ event }); } };
  const kms = new InProcessKms(audit);
  const meta = await kms.createKey({
    tenantId: 't1', alias: 'prod', origin: 'customer-cmek',
    rotationIntervalMs: 86_400_000, quorumTokens: ['admin-a', 'admin-b'],
  });
  assert.equal(meta.state, 'active');
  await assert.rejects(() => kms.createKey({
    tenantId: 't1', alias: 'x', origin: 'platform-hsm',
    rotationIntervalMs: 1, quorumTokens: ['only-one'],
  }), /Dual-control/);
  const active = await kms.getActiveKey('t1', 'prod');
  assert.equal(active.keyId, meta.keyId);
  const rotated = await kms.rotateKey(meta.keyId, ['admin-a', 'admin-c']);
  assert.notEqual(rotated.keyId, meta.keyId);
  const revoked = await kms.revokeKey(rotated.keyId, 'kill switch test', ['admin-a', 'admin-b']);
  assert.equal(revoked.state, 'revoked');
  assert.equal(isRotationDue(revoked, Date.now()), false);
});

test('E2E channel: ratchets advance and replay is rejected', () => {
  const user = E2eEndpoint.forUser('s1');
  const agent = E2eEndpoint.forAgent('s1');
  user.acceptHandshake(agent.handshake());
  agent.acceptHandshake(user.handshake());
  const f1 = user.encrypt('hello agent');
  const f2 = user.encrypt('second frame');
  assert.equal(agent.decrypt(f1), 'hello agent');
  assert.equal(agent.decrypt(f2), 'second frame');
  assert.throws(() => agent.decrypt(f1), /Replay/);
  assert.throws(() => agent.decrypt(f2), /Replay|Out-of-order/);
  const reply = agent.encrypt('hello user');
  assert.equal(user.decrypt(reply), 'hello user');
});

test('E2E channel rejects wrong-session and wrong-party frames', () => {
  const user = E2eEndpoint.forUser('s2');
  const agent = E2eEndpoint.forAgent('s2');
  user.acceptHandshake(agent.handshake());
  agent.acceptHandshake(user.handshake());
  const frame = user.encrypt('data');
  assert.throws(() => agent.decrypt({ ...frame, sessionId: 'other' }), /wrong session/);
  const user2 = E2eEndpoint.forUser('s3');
  const agent2 = E2eEndpoint.forAgent('s3');
  user2.acceptHandshake(agent2.handshake());
  agent2.acceptHandshake(user2.handshake());
  const other = user2.encrypt('x');
  assert.throws(() => agent.decrypt({ ...other, sessionId: 's2', aad: 's2|agent|0' }), /AAD|frame|session/i);
});

test('E2E session registry establishes and destroys sessions', () => {
  const registry = new E2eSessionRegistry();
  const { user, agent } = registry.establish('sess-1');
  const frame = user.encrypt('ping');
  assert.equal(agent.decrypt(frame), 'ping');
  assert.equal(registry.activeSessionCount(), 1);
  assert.equal(registry.destroy('sess-1'), true);
  assert.equal(registry.activeSessionCount(), 0);
});
