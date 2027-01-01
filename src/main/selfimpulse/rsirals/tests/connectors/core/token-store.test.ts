/** Encrypted token store: AES-256-GCM sealing, redacted summaries, persistence
 * sinks (memory + JSON file), tamper detection and token hygiene. */
import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EncryptedTokenStore,
  JsonFileCredentialSink,
  MemoryCredentialSink,
  deriveKey,
  openString,
  sealString,
} from '../../../src/connectors/core/auth/token-store.js';
import { ConnectorError } from '../../../src/connectors/core/errors/index.js';
import type { TokenBundle } from '../../../src/connectors/core/schemas/auth.js';

const T0 = 1_700_000_000_000;

function bundle(overrides: Partial<TokenBundle> = {}): TokenBundle {
  return {
    accessToken: 'xoxb-secret-access-token-1',
    tokenType: 'Bearer',
    refreshToken: 'xoxb-secret-refresh-token-1',
    expiresAt: T0 + 3_600_000,
    scopes: ['chat:write', 'channels:read'],
    obtainedAt: T0,
    accountId: 'acct-1',
    ...overrides,
  };
}

function makeStore(passphrase = 'correct horse battery staple', now: () => number = () => T0) {
  return new EncryptedTokenStore({ passphrase, now });
}

describe('crypto primitives', () => {
  const key = deriveKey('passphrase-123', 'salt');

  it('seals and opens strings symmetrically (AES-256-GCM)', () => {
    const sealed = sealString('attack at dawn 🌅', key);
    expect(sealed.iv).not.toContain('attack');
    expect(sealed.ciphertext).not.toContain('attack');
    expect(openString(sealed, key)).toBe('attack at dawn 🌅');
  });

  it('derives a deterministic 32-byte key and fails on tampering', () => {
    expect(deriveKey('passphrase-123', 'salt')).toEqual(key);
    expect(key).toHaveLength(32);
    const sealed = sealString('secret', key);
    const tampered = { ...sealed, ciphertext: Buffer.from('tampered-payload').toString('base64') };
    expect(() => openString(tampered, key)).toThrow();
  });

  it('produces a different IV per seal (semantic safety)', () => {
    const a = sealString('same message', key);
    const b = sealString('same message', key);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });
});

describe('EncryptedTokenStore (memory sink)', () => {
  it('round-trips token bundles exactly', async () => {
    const store = makeStore();
    const b = bundle();
    await store.put({ providerId: 'p1', platform: 'slack', mode: 'personal', kind: 'oauth2-pkce', bundle: b });
    const got = await store.get('p1');
    expect(got).toEqual(b);
    expect(await store.has('p1')).toBe(true);
    expect(await store.has('p2')).toBe(false);
    expect(await store.get('p2')).toBeNull();
  });

  it('exposes only redacted summaries (no token material)', async () => {
    const store = makeStore();
    await store.put({ providerId: 'p1', platform: 'slack', mode: 'personal', kind: 'oauth2-pkce', bundle: bundle() });
    const summary = await store.summary('p1');
    expect(summary).not.toBeNull();
    expect(summary).toMatchObject({
      tokenType: 'Bearer',
      expiresAt: T0 + 3_600_000,
      scopes: ['chat:write', 'channels:read'],
      obtainedAt: T0,
      accountId: 'acct-1',
      hasRefreshToken: true,
    });
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('xoxb');
    expect(summary!.fingerprint).toMatch(/^[0-9a-f]{16}$/);
  });

  it('never persists plaintext tokens: the sink sees only sealed envelopes', async () => {
    const sink = new MemoryCredentialSink();
    const store = new EncryptedTokenStore({ passphrase: 'a-long-passphrase', sink, now: () => T0 });
    const b = bundle();
    await store.put({ providerId: 'p1', platform: 'slack', mode: 'personal', kind: 'oauth2-pkce', bundle: b });
    const persisted = await sink.load();
    const record = persisted.get('p1')!;
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain(b.accessToken);
    expect(serialized).not.toContain(b.refreshToken!);
    expect(record.sealed.ciphertext.length).toBeGreaterThan(50);
  });

  it('upserts keep createdAt, refresh updatedAt and rotate summaries', async () => {
    const store = makeStore();
    await store.put({ providerId: 'p1', platform: 'slack', mode: 'personal', kind: 'oauth2-pkce', bundle: bundle() });
    await store.put({ providerId: 'p1', platform: 'slack', mode: 'personal', kind: 'oauth2-pkce', bundle: bundle({ accessToken: 'rotated-token-2', expiresAt: T0 + 7_200_000 }) });
    const summaries = await store.summaries();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.createdAt).toBe(T0);
    expect(summaries[0]!.updatedAt).toBe(T0);
    expect(summaries[0]!.summary.expiresAt).toBe(T0 + 7_200_000);
    expect(await store.get('p1')).toMatchObject({ accessToken: 'rotated-token-2' });
  });

  it('invalidates (revokes) credentials', async () => {
    const store = makeStore();
    await store.put({ providerId: 'p1', platform: 'slack', mode: 'personal', kind: 'oauth2-pkce', bundle: bundle() });
    await store.put({ providerId: 'p2', platform: 'discord', mode: 'personal', kind: 'bot-token', bundle: bundle({ accessToken: 'discord-token' }) });
    expect(await store.invalidate('p1')).toBe(true);
    expect(await store.invalidate('p1')).toBe(false);
    expect(await store.has('p1')).toBe(false);
    expect(await store.list()).toEqual(['p2']);
    expect(await store.list('discord')).toEqual(['p2']);
    expect(await store.list('slack')).toEqual([]);
  });

  it('rejects short passphrases up front', () => {
    expect(() => makeStore('short')).toThrow(ConnectorError);
  });

  it('detects a wrong passphrase as an integrity failure (no token leak)', async () => {
    const sink = new MemoryCredentialSink();
    const storeA = new EncryptedTokenStore({ passphrase: 'first-passphrase-1', sink, now: () => T0 });
    await storeA.put({ providerId: 'p1', platform: 'slack', mode: 'personal', kind: 'oauth2-pkce', bundle: bundle() });
    const storeB = new EncryptedTokenStore({ passphrase: 'second-passphrase', sink, now: () => T0 });
    await expect(storeB.get('p1')).rejects.toThrow(/integrity check/);
    // redacted summary is still readable (it is stored in the clear)
    expect((await storeB.summary('p1'))?.hasRefreshToken).toBe(true);
  });
});

describe('JsonFileCredentialSink', () => {
  it('persists across store instances and recreates on corruption', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rsirals-tokens-'));
    const path = join(dir, 'credentials.json');
    try {
      const sink = new JsonFileCredentialSink(path);
      const storeA = new EncryptedTokenStore({ passphrase: 'persist-passphrase', sink, now: () => T0 });
      await storeA.put({ providerId: 'p1', platform: 'slack', mode: 'personal', kind: 'oauth2-pkce', bundle: bundle() });

      const raw = await readFile(path, 'utf8');
      const parsed = JSON.parse(raw) as unknown[];
      expect(parsed).toHaveLength(1);
      expect(raw).not.toContain('xoxb-secret-access-token-1');

      // a second store over the same file decrypts the same bundle
      const storeB = new EncryptedTokenStore({ passphrase: 'persist-passphrase', sink: new JsonFileCredentialSink(path), now: () => T0 });
      expect(await storeB.get('p1')).toEqual(bundle());

      // corrupted store file → loads empty (fail-open read), writes recreate it
      await writeFile(path, 'not json at all', 'utf8');
      const storeC = new EncryptedTokenStore({ passphrase: 'persist-passphrase', sink: new JsonFileCredentialSink(path), now: () => T0 });
      expect(await storeC.list()).toEqual([]);
      await storeC.put({ providerId: 'p9', platform: 'matrix', mode: 'enterprise', kind: 'service-account', bundle: bundle({ accessToken: 'matrix-token' }) });
      expect(await storeC.has('p9')).toBe(true);
      expect(JSON.parse(await readFile(path, 'utf8')) as unknown[]).toHaveLength(1);

      // non-array payloads also load empty rather than throwing
      await writeFile(path, '{"not":"an array"}', 'utf8');
      const storeD = new EncryptedTokenStore({ passphrase: 'persist-passphrase', sink: new JsonFileCredentialSink(path), now: () => T0 });
      expect(await storeD.list()).toEqual([]);

      await new JsonFileCredentialSink(path).destroy();
      await expect(readFile(path, 'utf8')).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('treats a missing file as an empty store', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rsirals-tokens-'));
    try {
      const sink = new JsonFileCredentialSink(join(dir, 'never', 'created.json'));
      const store = new EncryptedTokenStore({ passphrase: 'persist-passphrase', sink });
      expect(await store.list()).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
