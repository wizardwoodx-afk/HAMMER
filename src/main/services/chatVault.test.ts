/**
 * Conversation Vault contract: identity/safety numbers, signed prekey
 * establishments (fail-closed), ratchet sealing (roundtrip, tamper, replay,
 * out-of-order, window), the hash-chained sealed transcript store (torn-tail
 * survival, sealed metadata), the channel runtime API and sealed device
 * migration.
 */
import { describe, expect, it } from 'vitest'
import * as nodeCrypto from 'node:crypto'
import { concat, toB64Url, toHex, utf8 } from '../ciphercore'
import {
  CHAIN_GENESIS,
  ChatVaultError,
  ConversationChannel,
  ConversationRatchet,
  crc32,
  MAX_RECORD_BYTES,
  PrekeyStore,
  PREKEY_BUNDLE_TTL_MS,
  TranscriptVault,
  acceptSession,
  exportSafetyCard,
  exportSession,
  generateChatIdentity,
  identityFingerprint,
  identitySafetyNumber,
  importSession,
  initiateSession,
  initialMessageDigest,
  openMessage,
  parseMessageFrame,
  prekeyBundleFromJson,
  prekeyBundleHash,
  prekeyBundleToJson,
  sealMessage,
  verifyPrekeyBundle,
  verifySessionEstablishment,
  verifyTranscriptChain,
  type ChatVaultRandom,
  type ChatVaultStorage,
  type ChatIdentity,
  type ConversationSession,
  type MessageContent
} from './chatVault'

// ---------------------------------------------------------------------------
// Deterministic ports
// ---------------------------------------------------------------------------

function testClock(start = 1_750_000_000_000): { now(): number; advance(ms: number): void } {
  let t = start
  return {
    now: () => t,
    advance: (ms) => {
      t += ms
    }
  }
}

function seededRandom(seed = 1): ChatVaultRandom {
  let state = seed >>> 0
  return {
    bytes(length) {
      const out = new Uint8Array(length)
      for (let i = 0; i < length; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        out[i] = state >>> 24
      }
      return out
    }
  }
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/')
}

function memoryStorage(): ChatVaultStorage & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>()
  return {
    files,
    async read(path) {
      const value = files.get(normalizePath(path))
      return value === undefined ? null : value.slice()
    },
    async write(path, data) {
      files.set(normalizePath(path), data.slice())
    },
    async append(path, data) {
      const key = normalizePath(path)
      const current = files.get(key) ?? new Uint8Array(0)
      files.set(key, concat(current, data))
    },
    async remove(path) {
      files.delete(normalizePath(path))
    },
    async list(dir) {
      const prefix = normalizePath(dir).replace(/\/?$/, '/')
      return [...files.keys()].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length))
    },
    async mkdir() {
      // flat key-value namespace: directories are prefixes
    }
  }
}

function fastKdfParams(): {
  kdf: 'scrypt'
  n: number
  r: number
  p: number
  length: number
  saltHex: string
} {
  return { kdf: 'scrypt', n: 16384, r: 8, p: 1, length: 32, saltHex: '00112233445566778899aabbccddeeff' }
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let pairSeed = 11

interface Pair {
  readonly alice: ChatIdentity
  readonly bob: ChatIdentity
  readonly prekeys: PrekeyStore
  readonly bundle: ReturnType<PrekeyStore['buildBundle']>
  readonly initiator: ConversationSession
  readonly responder: ConversationSession
  readonly initialMessage: ReturnType<typeof initiateSession>['initialMessage']
  readonly clock: ReturnType<typeof testClock>
  readonly random: ChatVaultRandom
}

function establishedPair(opts: { window?: number } = {}): Pair {
  const clock = testClock()
  const random = seededRandom(pairSeed++)
  const env = { clock, random }
  const alice = generateChatIdentity()
  const bob = generateChatIdentity()
  const prekeys = new PrekeyStore(env)
  const bundle = prekeys.buildBundle(bob)
  const { session: initiator, initialMessage } = initiateSession(alice, bundle, { env, window: opts.window })
  const { session: responder } = acceptSession(bob, prekeys, initialMessage, { env })
  return { alice, bob, prekeys, bundle, initiator, responder, initialMessage, clock, random }
}

let seqCounter = 0
function content(text: string, overrides: Partial<MessageContent> = {}): MessageContent {
  return { role: 'user', text, at: 1_750_000_000_000 + seqCounter, seq: seqCounter++, ...overrides }
}

/** Signs a digest with an identity's Ed25519 key (test-side forgery helper). */
function signWithIdentity(identity: ChatIdentity, message: Uint8Array): Uint8Array {
  const privateKey = nodeCrypto.createPrivateKey({
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      d: toB64Url(identity.secret.sigSecretKey),
      x: toB64Url(identity.public.sigPublicKey)
    },
    format: 'jwk'
  } as never)
  return new Uint8Array(nodeCrypto.sign(null, Buffer.from(message), privateKey))
}

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

describe('conversation identity', () => {
  it('derives symmetric safety numbers and stable fingerprints', () => {
    const a = generateChatIdentity()
    const b = generateChatIdentity()
    const ab = identitySafetyNumber(a.public, b.public)
    const ba = identitySafetyNumber(b.public, a.public)
    expect(ab).toBe(ba)
    expect(ab).toMatch(/^\d{30}$/)
    expect(identityFingerprint(a.public)).toBe(identityFingerprint(a.public))
    expect(identityFingerprint(a.public)).not.toBe(identityFingerprint(b.public))
    expect(identityFingerprint(a.public)).toMatch(/^[0-9a-f]{8}(\.[0-9a-f]{8}){3}$/)
  })

  it('rejects malformed public keys in the canonical form', () => {
    const a = generateChatIdentity()
    expect(() =>
      identitySafetyNumber({ ...a.public, kemPublicKey: new Uint8Array(31) }, a.public)
    ).toThrow(ChatVaultError)
  })
})

// ---------------------------------------------------------------------------
// Prekey bundles
// ---------------------------------------------------------------------------

describe('signed prekey bundles', () => {
  it('signs a bundle the peer can verify, and rejects any tampering', () => {
    const bob = generateChatIdentity()
    const prekeys = new PrekeyStore()
    const bundle = prekeys.buildBundle(bob)
    expect(verifyPrekeyBundle(bundle)).toBe(true)
    expect(verifyPrekeyBundle({ ...bundle, createdAt: bundle.createdAt + 1 })).toBe(false)
    expect(verifyPrekeyBundle({ ...bundle, prekeyDhPub: new Uint8Array(32) })).toBe(false)
    expect(verifyPrekeyBundle({ ...bundle, signature: new Uint8Array(64) })).toBe(false)
    // the bundle is bound to one prekey id
    expect(prekeyBundleHash(bundle)).not.toEqual(prekeyBundleHash({ ...bundle, prekeyId: bundle.prekeyId + 'x' }))
  })

  it('round-trips through its JSON transport form', () => {
    const bob = generateChatIdentity()
    const bundle = new PrekeyStore().buildBundle(bob)
    const parsed = prekeyBundleFromJson(prekeyBundleToJson(bundle))
    expect(parsed.prekeyId).toBe(bundle.prekeyId)
    expect(parsed.identityKemPub).toEqual(bundle.identityKemPub)
    expect(verifyPrekeyBundle(parsed)).toBe(true)
    expect(() => prekeyBundleFromJson('{')).toThrow(ChatVaultError)
    expect(() => prekeyBundleFromJson('{"version":1}')).toThrow(ChatVaultError)
  })

  it('caps the store and tombstones consumed prekeys', () => {
    const prekeys = new PrekeyStore()
    const first = prekeys.generatePrekey()
    prekeys.consume(first.prekeyId)
    expect(() => prekeys.consume(first.prekeyId)).toThrow(/replay/)
    try {
      prekeys.consume(first.prekeyId)
    } catch (error) {
      expect((error as ChatVaultError).code).toBe('chatvault/replay')
    }
    expect(prekeys.activeCount()).toBe(0)
    prekeys.generatePrekey()
    expect(prekeys.activeCount()).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Establishment
// ---------------------------------------------------------------------------

describe('session establishment', () => {
  it('establishes matching sessions on both sides', () => {
    const pair = establishedPair()
    expect(pair.initiator.safetyNumber).toBe(pair.responder.safetyNumber)
    expect(pair.initiator.peerFingerprint).toBe(identityFingerprint(pair.bob.public))
    expect(pair.responder.peerFingerprint).toBe(identityFingerprint(pair.alice.public))
    expect(pair.initiator.role).toBe('initiator')
    expect(pair.responder.role).toBe('responder')
    expect(pair.initiator.sessionId).toBe(pair.responder.sessionId)
  })

  it('fails closed on a tampered bundle before any secret exists', () => {
    const clock = testClock()
    const env = { clock, random: seededRandom(3) }
    const bob = generateChatIdentity()
    const prekeys = new PrekeyStore(env)
    const bundle = prekeys.buildBundle(bob)
    expect(() =>
      initiateSession(generateChatIdentity(), { ...bundle, createdAt: bundle.createdAt + 5 }, { env })
    ).toThrow(/signature verification failed/)
  })

  it('rejects stale and future-dated bundles', () => {
    const clock = testClock()
    const env = { clock, random: seededRandom(4) }
    const bob = generateChatIdentity()
    const prekeys = new PrekeyStore(env)
    const bundle = prekeys.buildBundle(bob)
    expect(() =>
      initiateSession(generateChatIdentity(), bundle, { env, now: bundle.createdAt + PREKEY_BUNDLE_TTL_MS + 1 })
    ).toThrow(/stale/)
    expect(() =>
      initiateSession(generateChatIdentity(), bundle, { env, now: bundle.createdAt - 10 * 60 * 1000 })
    ).toThrow(/future/)
  })

  it('rejects a replayed establishment (single-use prekey)', () => {
    const pair = establishedPair()
    expect(() =>
      acceptSession(pair.bob, pair.prekeys, pair.initialMessage, { env: { clock: pair.clock, random: pair.random } })
    ).toThrow(/replay/)
  })

  it('rejects unknown prekeys and bundles the responder never signed', () => {
    const clock = testClock()
    const env = { clock, random: seededRandom(71) }
    const alice = generateChatIdentity()
    const bob = generateChatIdentity()
    const prekeys = new PrekeyStore(env)
    const bundle = prekeys.buildBundle(bob)
    const { initialMessage } = initiateSession(alice, bundle, { env })
    expect(() =>
      acceptSession(bob, prekeys, { ...initialMessage, prekeyId: 'unknown-prekey' }, { env })
    ).toThrow(/stale or forged/)
    expect(() =>
      acceptSession(bob, prekeys, { ...initialMessage, bundleHash: new Uint8Array(32) }, { env })
    ).toThrow(/bundle hash mismatch/)
  })

  it('rejects a tampered initiator signature and a pinned-peer mismatch', () => {
    const pair = establishedPair()
    const env = { clock: pair.clock, random: pair.random }
    const other = generateChatIdentity()
    // prekey consumed by the fixture, so rebuild the responder store for each case
    const fresh = new PrekeyStore(env)
    const bundle = fresh.buildBundle(pair.bob)
    const { initialMessage } = initiateSession(other, bundle, { env })
    expect(() =>
      acceptSession(pair.bob, fresh, { ...initialMessage, ratchetWindow: initialMessage.ratchetWindow + 1 }, { env })
    ).toThrow(/initiator signature verification failed/)

    const fresh2 = new PrekeyStore(env)
    const bundle2 = fresh2.buildBundle(pair.bob)
    const started = initiateSession(other, bundle2, { env })
    expect(() =>
      acceptSession(pair.bob, fresh2, started.initialMessage, { env, expectedPeerFingerprint: identityFingerprint(pair.alice.public) })
    ).toThrow(/does not match the pinned peer/)
  })

  it('confirms the root before creating a session (key confirmation)', () => {
    const clock = testClock()
    const env = { clock, random: seededRandom(9) }
    const alice = generateChatIdentity()
    const bob = generateChatIdentity()
    const prekeys = new PrekeyStore(env)
    const bundle = prekeys.buildBundle(bob)
    const started = initiateSession(alice, bundle, { env })
    // A message signed by the initiator whose root binding does not match the
    // root either side derives: only the responder-side confirmation catches it.
    const forged = { ...started.initialMessage, rootBinding: new Uint8Array(32).fill(7) }
    const signed = { ...forged, signature: signWithIdentity(alice, initialMessageDigest(forged)) }
    expect(() => acceptSession(bob, prekeys, signed, { env })).toThrow(/root confirmation failed/)
  })
})

// ---------------------------------------------------------------------------
// Message sealing
// ---------------------------------------------------------------------------

describe('ratchet sealing', () => {
  it('round-trips messages in both directions', () => {
    const pair = establishedPair()
    const out = sealMessage(pair.initiator, content('hello'))
    const opened = openMessage(pair.responder, out.wire)
    expect(opened.content.text).toBe('hello')
    expect(opened.prevChain).toBe(CHAIN_GENESIS)
    expect(opened.chainHash).toBe(out.chainHash)

    const reply = sealMessage(pair.responder, content('hi back'))
    const got = openMessage(pair.initiator, reply.wire)
    expect(got.content.text).toBe('hi back')
    expect(got.prevChain).toBe(out.chainHash)
  })

  it('rejects tampered frames and frames from another session', () => {
    const pair = establishedPair()
    const out = sealMessage(pair.initiator, content('secret'))
    const tampered = out.wire.slice()
    tampered[tampered.length - 1] ^= 0xff
    expect(() => openMessage(pair.responder, tampered)).toThrow(/authentication failed/)
    const other = establishedPair()
    expect(() => openMessage(other.responder, out.wire)).toThrow(/session tag mismatch/)
    expect(() => openMessage(pair.responder, new Uint8Array(5))).toThrow(/too small/)
  })

  it('an unauthenticated frame never advances the receive ratchet', () => {
    const pair = establishedPair()
    // First inbound frame performs a DH step; a forged copy must roll it back.
    const first = sealMessage(pair.initiator, content('first'))
    const forged = first.wire.slice()
    forged[forged.length - 1] ^= 0xff
    expect(() => openMessage(pair.responder, forged)).toThrow(/authentication failed/)
    expect(openMessage(pair.responder, first.wire).content.text).toBe('first')

    // Same on the established chain: a bad frame must not burn its n.
    const second = sealMessage(pair.initiator, content('second'))
    const forgedSecond = second.wire.slice()
    forgedSecond[forgedSecond.length - 1] ^= 0xff
    expect(() => openMessage(pair.responder, forgedSecond)).toThrow(/authentication failed/)
    expect(openMessage(pair.responder, second.wire).content.text).toBe('second')
  })

  it('rejects duplicates and beyond-window gaps with typed errors', () => {
    const pair = establishedPair({ window: 2 })
    const first = sealMessage(pair.initiator, content('m0'))
    openMessage(pair.responder, first.wire)
    expect(() => openMessage(pair.responder, first.wire)).toThrow(/replay|duplicate/)

    const pair2 = establishedPair({ window: 2 })
    const sent = [0, 1, 2, 3].map((i) => sealMessage(pair2.initiator, content(`g${i}`)))
    expect(() => openMessage(pair2.responder, sent[3]!.wire)).toThrow(/skipped-key window/)
  })

  it('delivers out of order within the skipped-key window', () => {
    const pair = establishedPair()
    const sent = [0, 1, 2].map((i) => sealMessage(pair.initiator, content(`o${i}`)))
    const third = openMessage(pair.responder, sent[2]!.wire)
    const first = openMessage(pair.responder, sent[0]!.wire)
    const second = openMessage(pair.responder, sent[1]!.wire)
    expect(third.content.text).toBe('o2')
    expect(first.content.text).toBe('o0')
    expect(second.content.text).toBe('o1')
  })

  it('keeps a verifiable hash chain over decrypted entries', () => {
    const pair = establishedPair()
    const local: { prevChain: string; chainHash: string }[] = []
    for (const text of ['a', 'b', 'c']) {
      const out = sealMessage(pair.initiator, content(text))
      const opened = openMessage(pair.responder, out.wire)
      local.push({ prevChain: opened.prevChain, chainHash: opened.chainHash })
    }
    expect(verifyTranscriptChain(local).ok).toBe(true)
    const tampered = [...local]
    tampered[1] = { ...tampered[1]!, prevChain: 'forged' }
    const report = verifyTranscriptChain(tampered)
    expect(report.ok).toBe(false)
    expect(report.breakIndex).toBe(1)
    expect(verifyTranscriptChain([]).ok).toBe(true)
  })

  it('validates content strictly (no inline attachment bytes, bounded text)', () => {
    const pair = establishedPair()
    expect(() =>
      sealMessage(pair.initiator, {
        role: 'user',
        text: 'x',
        at: 1,
        seq: seqCounter++,
        // raw bytes under an unknown key are rejected by the strict schema
        data: new Uint8Array(4)
      } as unknown as MessageContent)
    ).toThrow(/schema violation/)
    expect(() => sealMessage(pair.initiator, content('x', { seq: -1 }))).toThrow(/schema violation/)
    const withRef = sealMessage(pair.initiator, {
      role: 'agent',
      text: 'see attached',
      attachments: [{ fileVaultId: 'rec-1', name: 'a.pdf', mime: 'application/pdf', size: 10 }],
      at: 1,
      seq: seqCounter++
    })
    const opened = openMessage(pair.responder, withRef.wire)
    expect(opened.content.attachments?.[0]?.fileVaultId).toBe('rec-1')
  })

  it('parses frames structurally without advancing the ratchet', () => {
    const pair = establishedPair()
    const out = sealMessage(pair.initiator, content('parse me'))
    const parsed = parseMessageFrame(out.wire)
    expect(parsed.type).toBe(1)
    expect(parsed.header.n).toBe(0)
    expect(parsed.ciphertext.length).toBeGreaterThan(16)
    const bad = out.wire.slice()
    bad[0] = 99
    expect(() => parseMessageFrame(bad)).toThrow(/unsupported message frame version/)
  })

  it('serializes and restores a ratchet snapshot', () => {
    const pair = establishedPair()
    sealMessage(pair.initiator, content('one'))
    const snapshot = pair.initiator.ratchet.snapshot()
    const restored = ConversationRatchet.fromSnapshot(snapshot)
    // the restored ratchet must produce exactly the next key the original would
    const original = pair.initiator.ratchet.nextSendMessageKey()
    const copy = restored.nextSendMessageKey()
    expect(toHex(copy.key)).toBe(toHex(original.key))
    expect(copy.header.n).toBe(original.header.n)
    expect(toHex(copy.header.dh)).toBe(toHex(original.header.dh))
    expect(() => ConversationRatchet.fromSnapshot({ ...snapshot, rootKey: 'zz' })).toThrow(ChatVaultError)
    expect(() =>
      ConversationRatchet.fromSnapshot({ ...snapshot, selfDh: undefined } as unknown as ReturnType<ConversationRatchet['snapshot']>)
    ).toThrow(ChatVaultError)
  })
})

// ---------------------------------------------------------------------------
// Transcript vault
// ---------------------------------------------------------------------------

describe('sealed transcript vault', () => {
  function makeVault(): {
    vault: TranscriptVault
    storage: ReturnType<typeof memoryStorage>
    key: Uint8Array
    clock: ReturnType<typeof testClock>
  } {
    const clock = testClock()
    const storage = memoryStorage()
    const key = seededRandom(21).bytes(32)
    const vault = new TranscriptVault({ vaultKey: key, rootDir: 'vault', storage, env: { clock, random: seededRandom(22) } })
    return { vault, storage, key, clock }
  }

  const sessionId = '018f4a3e-7b2c-7d4e-8f01-2a4b6c8d9e10'

  it('computes the standard CRC32 check value', () => {
    expect(crc32(utf8('123456789'))).toBe(0xcbf43926)
    expect(crc32(new Uint8Array(0))).toBe(0)
  })

  it('appends records and reads them back in order', async () => {
    const { vault } = makeVault()
    await vault.append(sessionId, new Uint8Array([1, 2, 3]), { seq: 0, chainHead: 'aa', peerFingerprint: 'fp' })
    await vault.append(sessionId, new Uint8Array([4, 5]), { seq: 1, chainHead: 'bb' })
    const read = await vault.readConversation(sessionId)
    expect(read.tailError).toBeNull()
    expect(read.records.map((r) => [...r])).toEqual([
      [1, 2, 3],
      [4, 5]
    ])
    const meta = await vault.getConversationMeta(sessionId)
    expect(meta).toMatchObject({ messageCount: 2, lastSeq: 1, chainHead: 'bb', peerFingerprint: 'fp' })
    expect((await vault.listConversations()).length).toBe(1)
  })

  it('never stores conversation ids in the clear', async () => {
    const { vault, storage } = makeVault()
    await vault.append(sessionId, new Uint8Array([9]), { seq: 0 })
    const index = storage.files.get('vault/index.cvi')!
    expect(index).toBeInstanceOf(Uint8Array)
    const text = Buffer.from(index).toString('latin1')
    expect(text.includes(sessionId)).toBe(false)
    expect(text.includes('conversations')).toBe(false)
  })

  it('reports a torn tail without losing earlier records', async () => {
    const { vault, storage } = makeVault()
    await vault.append(sessionId, new Uint8Array([1, 2, 3]), { seq: 0 })
    await vault.append(sessionId, new Uint8Array([4, 5, 6]), { seq: 1 })
    const path = `vault/conversations/${sessionId}.cvlog`
    const bytes = storage.files.get(path)!
    storage.files.set(path, bytes.subarray(0, bytes.length - 2))
    const read = await vault.readConversation(sessionId)
    expect(read.records.length).toBe(1)
    expect(read.tailError?.code).toBe('chatvault/record-corrupt')
    expect(read.tailError?.message).toMatch(/truncated trailing record/)
  })

  it('reports a CRC mismatch instead of returning corrupt bytes', async () => {
    const { vault, storage } = makeVault()
    await vault.append(sessionId, new Uint8Array([1, 2, 3]), { seq: 0 })
    const path = `vault/conversations/${sessionId}.cvlog`
    const bytes = storage.files.get(path)!
    bytes[10] ^= 0xff
    const read = await vault.readConversation(sessionId)
    expect(read.records.length).toBe(0)
    expect(read.tailError?.message).toMatch(/checksum mismatch/)
  })

  it('refuses oversized records, unknown sessions and locked use', async () => {
    const { vault } = makeVault()
    await expect(vault.append(sessionId, new Uint8Array(MAX_RECORD_BYTES + 1))).rejects.toThrow(/maximum size/)
    await expect(vault.append('not-a-uuid', new Uint8Array(1))).rejects.toThrow(/UUID/)
    await expect(vault.readConversation(sessionId)).rejects.toThrow(/missing/)
    vault.lock()
    await expect(vault.append(sessionId, new Uint8Array(1))).rejects.toThrow(/locked/)
  })

  it('updates summaries and deletes conversations with a zero overwrite', async () => {
    const { vault, storage } = makeVault()
    await vault.append(sessionId, new Uint8Array([1]), { seq: 0 })
    await vault.updateConversationMeta(sessionId, { summary: 'talked about keys' })
    const listed = await vault.listConversations()
    expect(listed[0]?.summary).toBe('talked about keys')
    await vault.deleteConversation(sessionId)
    expect(await vault.hasConversation(sessionId)).toBe(false)
    expect(storage.files.has(`vault/conversations/${sessionId}.cvlog`)).toBe(false)
  })

  it('refuses to open the index under a different vault key', async () => {
    const { vault, storage } = makeVault()
    await vault.append(sessionId, new Uint8Array([1]), { seq: 0 })
    const other = new TranscriptVault({
      vaultKey: seededRandom(99).bytes(32),
      rootDir: 'vault',
      storage,
      env: { clock: testClock(), random: seededRandom(23) }
    })
    await expect(other.listConversations()).rejects.toThrow(/failed to open/)
  })
})

// ---------------------------------------------------------------------------
// Channel
// ---------------------------------------------------------------------------

describe('conversation channel', () => {
  it('sends and receives through the store while keeping a decrypted view', async () => {
    const pair = establishedPair()
    const storage = memoryStorage()
    const vault = new TranscriptVault({
      vaultKey: seededRandom(31).bytes(32),
      rootDir: 'vault',
      storage,
      env: { clock: pair.clock, random: pair.random }
    })
    const aliceChannel = new ConversationChannel(pair.initiator, vault, { env: { clock: pair.clock, random: pair.random } })
    const bobChannel = new ConversationChannel(pair.responder, vault, { env: { clock: pair.clock, random: pair.random } })

    const sent = await aliceChannel.sendMessage('user', 'ping')
    const received = await bobChannel.receiveWire(sent.wire)
    expect(received.content.text).toBe('ping')
    expect(aliceChannel.history().length).toBe(1)
    expect(bobChannel.history(1)[0]?.direction).toBe('in')
    const meta = await aliceChannel.meta()
    expect(meta.messageCount).toBe(2)
    await aliceChannel.setSummary('ping pong')
    expect((await aliceChannel.meta()).summary).toBe('ping pong')

    const records = await vault.readConversation(pair.initiator.sessionId)
    expect(records.records.length).toBe(2)
    expect(records.tailError).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Verification + migration
// ---------------------------------------------------------------------------

describe('verification and device migration', () => {
  it('replays the establishment and reports every check', () => {
    const pair = establishedPair()
    const report = verifySessionEstablishment(pair.bob, pair.prekeys, pair.initialMessage, pair.responder)
    expect(report.ok).toBe(true)
    expect(report.checks.every((c) => c.ok)).toBe(true)
    const tampered = verifySessionEstablishment(
      pair.bob,
      pair.prekeys,
      { ...pair.initialMessage, ratchetWindow: pair.initialMessage.ratchetWindow + 1 },
      pair.responder
    )
    expect(tampered.ok).toBe(false)
    expect(tampered.checks.find((c) => c.name === 'initiator-signature')?.ok).toBe(false)
  })

  it('retains only an establishment digest, never the live root or DH secret', () => {
    const pair = establishedPair()
    const establishment = pair.initiator.establishment as unknown as Record<string, unknown>
    expect(establishment.rootKey).toBeUndefined()
    expect(establishment.ourDh).toBeUndefined()
    expect(pair.initiator.establishment.rootDigest).toHaveLength(32)
    // Audit replay still binds to the session through the digest.
    const report = verifySessionEstablishment(pair.bob, pair.prekeys, pair.initialMessage, pair.responder)
    expect(report.ok).toBe(true)
    expect(report.checks.find((c) => c.name === 'root-recompute')?.ok).toBe(true)
  })

  it('builds matching safety cards for both sides', () => {
    const pair = establishedPair()
    const aliceCard = exportSafetyCard(pair.initiator, pair.alice.public)
    const bobCard = exportSafetyCard(pair.responder, pair.bob.public)
    expect(aliceCard.safetyNumber).toBe(bobCard.safetyNumber)
    expect(aliceCard.sessionId).toBe(bobCard.sessionId)
    expect(aliceCard.peerFingerprint).toBe(identityFingerprint(pair.bob.public))
    expect(aliceCard.selfFingerprint).toBe(identityFingerprint(pair.alice.public))
  })

  it('exports and imports a live session, continuing the ratchet seamlessly', async () => {
    const pair = establishedPair()
    // advance both ratchets a little first
    const m0 = sealMessage(pair.initiator, content('before export'))
    openMessage(pair.responder, m0.wire)

    const exported = await exportSession(pair.initiator, pair.alice.public, 'correct horse battery staple', {
      kdfParams: fastKdfParams()
    })
    expect(exported.includes('rootKey')).toBe(false)
    const restored = await importSession(exported, 'correct horse battery staple')
    expect(restored.sessionId).toBe(pair.initiator.sessionId)
    expect(restored.safetyNumber).toBe(pair.initiator.safetyNumber)
    // The audit digest survives migration; the secret root never does.
    expect(toHex(restored.establishment.rootDigest)).toBe(toHex(pair.initiator.establishment.rootDigest))

    // peer continues, restored session opens
    const fromPeer = sealMessage(pair.responder, content('after export'))
    const opened = openMessage(restored, fromPeer.wire)
    expect(opened.content.text).toBe('after export')
    // restored session continues sending, peer opens
    const back = sealMessage(restored, content('from new device'))
    const peerGot = openMessage(pair.responder, back.wire)
    expect(peerGot.content.text).toBe('from new device')
  })

  it('rejects a wrong passphrase and a corrupted export', async () => {
    const pair = establishedPair()
    const exported = await exportSession(pair.initiator, pair.alice.public, 'passphrase-one', {
      kdfParams: fastKdfParams()
    })
    await expect(importSession(exported, 'passphrase-two')).rejects.toThrow(/wrong passphrase/)
    const parsed = JSON.parse(exported) as { sealedState: string }
    parsed.sealedState = parsed.sealedState.slice(0, -4) + 'AAAA'
    await expect(importSession(JSON.stringify(parsed), 'passphrase-one')).rejects.toThrow(ChatVaultError)
    await expect(importSession('{"format":"other"}', 'x')).rejects.toThrow(/unknown session export format/)
  })
})
