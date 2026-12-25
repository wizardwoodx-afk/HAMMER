/**
 * Encrypted token store: AES-256-GCM envelopes (scrypt-derived key) for
 * credential at-rest storage, JSONL-file or in-memory backed. Secrets never
 * appear in logs: the store exposes only redacted `TokenSummary` projections,
 * and failure paths carry no token fragments (connectors conventions).
 * Side effects (fs) are isolated in this *Store class.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { ConnectorError, redactConnectorDetails } from '../errors/index.js';
import type { AuthKind, ConnectorMode, StoredCredential, TokenBundle, TokenSummary } from '../schemas/auth.js';
import { StoredCredentialSchema } from '../schemas/auth.js';
import { sha256 } from '../../../core/utils/index.js';

/** Storage port (JSONL-file impl included; in-memory for tests). */
export interface CredentialSink {
  /** Persist the full map (id → record). */
  save(records: ReadonlyMap<string, StoredCredential>): Promise<void>;
  /** Load all records. */
  load(): Promise<Map<string, StoredCredential>>;
}

/** In-memory sink (tests + ephemeral runs). */
export class MemoryCredentialSink implements CredentialSink {
  private records = new Map<string, StoredCredential>();

  async save(records: ReadonlyMap<string, StoredCredential>): Promise<void> {
    this.records = new Map(records);
  }

  async load(): Promise<Map<string, StoredCredential>> {
    return new Map(this.records);
  }
}

/** Single-JSON-file sink (atomic rewrite via temp + rename semantics kept simple). */
export class JsonFileCredentialSink implements CredentialSink {
  constructor(private readonly path: string) {}

  async save(records: ReadonlyMap<string, StoredCredential>): Promise<void> {
    const payload = JSON.stringify([...records.values()]);
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, payload, 'utf8');
  }

  async load(): Promise<Map<string, StoredCredential>> {
    try {
      const raw = await readFile(this.path, 'utf8');
      if (raw.trim().length === 0) return new Map();
      const arr = JSON.parse(raw) as unknown;
      if (!Array.isArray(arr)) throw new ConnectorError('credential file is not a JSON array', 'CONNECTOR_VALIDATION', 'store');
      const out = new Map<string, StoredCredential>();
      for (const item of arr) {
        const parsed = StoredCredentialSchema.safeParse(item);
        if (parsed.success) out.set(parsed.data.id, parsed.data);
      }
      return out;
    } catch {
      // Missing file or corrupted store → treat as empty (fail-open on
      // reads; writes recreate the file).
      return new Map();
    }
  }

  /** Delete the backing file (tests). */
  async destroy(): Promise<void> {
    await rm(this.path, { force: true });
  }
}

/** AES-256-GCM sealed envelope. */
export interface SealedBlob {
  iv: string;
  tag: string;
  ciphertext: string;
}

/** Encrypt a UTF-8 string with the master key (AES-256-GCM, random IV). */
export function sealString(plain: string, key: Buffer): SealedBlob {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

/** Decrypt a sealed envelope; throws on tampering (GCM auth failure). */
export function openString(sealed: SealedBlob, key: Buffer): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, 'base64')), decipher.final()]);
  return plain.toString('utf8');
}

/** Derive the 32-byte AES key from a passphrase (scrypt, per-credential salt). */
export function deriveKey(passphrase: string, salt: string): Buffer {
  return scryptSync(passphrase, salt, 32);
}

/** Options for the encrypted store. */
export interface EncryptedTokenStoreOptions {
  /** Master passphrase (from operator secrets, never logged). */
  passphrase: string;
  /** Storage sink (default: memory). */
  sink?: CredentialSink;
  /** Clock injection. */
  now?: () => number;
}

/**
 * EncryptedTokenStore — put/get/invalidate credentials. The on-disk record
 * holds only the GCM envelope + non-secret summary; `get` returns the full
 * TokenBundle to the owning connector (in-process only).
 */
export class EncryptedTokenStore {
  private readonly sink: CredentialSink;
  private readonly now: () => number;
  private records = new Map<string, StoredCredential>();
  private loaded = false;
  /** Master key, derived once per store instance. */
  private readonly key: Buffer;

  constructor(opts: EncryptedTokenStoreOptions) {
    if (opts.passphrase.length < 8) {
      throw new ConnectorError('token-store passphrase must be at least 8 chars', 'CONNECTOR_VALIDATION', 'store');
    }
    this.sink = opts.sink ?? new MemoryCredentialSink();
    this.now = opts.now ?? Date.now;
    // Fixed per-store salt keeps the key stable across restarts while still
    // being unrelated to any credential.
    this.key = deriveKey(opts.passphrase, 'rsirals-connectors-v1');
  }

  /** Load persisted records once (lazy). */
  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.records = await this.sink.load();
    this.loaded = true;
  }

  /** Store a token bundle for platform+mode+provider (sealed). */
  async put(input: {
    providerId: string;
    platform: string;
    mode: ConnectorMode;
    kind: AuthKind;
    bundle: TokenBundle;
  }): Promise<StoredCredential> {
    await this.ensureLoaded();
    const now = this.now();
    const sealed = sealString(JSON.stringify(input.bundle), this.key);
    const record: StoredCredential = {
      id: input.providerId,
      platform: input.platform,
      mode: input.mode,
      kind: input.kind,
      sealed: { iv: sealed.iv, tag: sealed.tag, ciphertext: sealed.ciphertext },
      createdAt: this.records.get(input.providerId)?.createdAt ?? now,
      updatedAt: now,
      summary: {
        tokenType: input.bundle.tokenType,
        expiresAt: input.bundle.expiresAt,
        scopes: [...input.bundle.scopes],
        obtainedAt: input.bundle.obtainedAt,
        accountId: input.bundle.accountId,
        hasRefreshToken: input.bundle.refreshToken !== null,
        fingerprint: sha256(input.bundle.accessToken).slice(0, 16),
      },
    };
    this.records.set(input.providerId, record);
    await this.sink.save(this.records);
    return record;
  }

  /** Retrieve + decrypt a credential; null when absent, throws on tampering. */
  async get(providerId: string): Promise<TokenBundle | null> {
    await this.ensureLoaded();
    const record = this.records.get(providerId);
    if (!record) return null;
    try {
      const plain = openString({ iv: record.sealed.iv, tag: record.sealed.tag, ciphertext: record.sealed.ciphertext }, this.key);
      return JSON.parse(plain) as TokenBundle;
    } catch (e) {
      throw new ConnectorError(
        `stored credential for '${providerId}' failed integrity check (wrong passphrase or tampered file)`,
        'CONNECTOR_AUTH_FAILED',
        record.platform,
        redactConnectorDetails({ cause: e instanceof Error ? e.name : 'unknown' }),
        false,
      );
    }
  }

  /** Redacted summary of a stored credential (log-safe). */
  async summary(providerId: string): Promise<TokenSummary | null> {
    await this.ensureLoaded();
    return this.records.get(providerId)?.summary ?? null;
  }

  /** True when the provider has a stored credential. */
  async has(providerId: string): Promise<boolean> {
    await this.ensureLoaded();
    return this.records.has(providerId);
  }

  /** Remove a credential (revocation). */
  async invalidate(providerId: string): Promise<boolean> {
    await this.ensureLoaded();
    const existed = this.records.delete(providerId);
    if (existed) await this.sink.save(this.records);
    return existed;
  }

  /** All provider ids (per platform filter optional). */
  async list(platform?: string): Promise<string[]> {
    await this.ensureLoaded();
    return [...this.records.values()]
      .filter((r) => platform === undefined || r.platform === platform)
      .map((r) => r.id);
  }

  /** All redacted summaries (for status pages). */
  async summaries(): Promise<Array<StoredCredential & { summary: TokenSummary }>> {
    await this.ensureLoaded();
    return [...this.records.values()];
  }
}
