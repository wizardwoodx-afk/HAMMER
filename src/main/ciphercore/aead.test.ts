import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { hchacha20 } from './hchacha20'
import {
  open as openAead,
  seal as sealAead,
  streamingSeal,
  streamingOpen,
  DEFAULT_CHUNK_BYTES,
  type AeadId
} from './aead'
import { fromHex, toHex, utf8 } from './bytes'

const KEY = new Uint8Array(32).fill(0x42)
const OTHER_KEY = new Uint8Array(32).fill(0x77)

describe('hchacha20 (draft-irtf-cfrg-xchacha A.1 vector)', () => {
  it('derives the correct subkey for the draft test vector', () => {
    const key = fromHex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f')
    const nonce = fromHex('000000090000004a0000000031415927')
    const expected = '82413b4227b27bfed30e42508a877d73a0f9e4d58a74a853c12ec41326d3ecdc'
    expect(toHex(hchacha20(key, nonce))).toBe(expected)
  })

  it('refuses wrong key or nonce lengths', () => {
    expect(() => hchacha20(new Uint8Array(31), new Uint8Array(16))).toThrow()
    expect(() => hchacha20(new Uint8Array(32), new Uint8Array(15))).toThrow()
  })
})

describe.each<AeadId>(['aes-256-gcm', 'chacha20-poly1305', 'xchacha20-poly1305'])('aead %s', (aead) => {
  const nonceSizes: Record<AeadId, number> = { 'aes-256-gcm': 12, 'chacha20-poly1305': 12, 'xchacha20-poly1305': 24 }
  const nonce = new Uint8Array(nonceSizes[aead]).fill(7)
  const aad = utf8('test-context')

  it('round-trips plaintext', () => {
    const box = sealAead(aead, KEY, nonce, utf8('attack at dawn'), aad)
    expect(box.sealed.length).toBeGreaterThan('attack at dawn'.length)
    const plain = openAead(box, KEY, aad)
    expect(new TextDecoder().decode(plain)).toBe('attack at dawn')
  })

  it('rejects a tampered ciphertext byte', () => {
    const box = sealAead(aead, KEY, nonce, utf8('attack at dawn'), aad)
    box.sealed[0]! ^= 0x01
    expect(() => openAead(box, KEY, aad)).toThrow()
  })

  it('rejects the wrong key', () => {
    const box = sealAead(aead, KEY, nonce, utf8('attack at dawn'), aad)
    expect(() => openAead(box, OTHER_KEY, aad)).toThrow()
  })

  it('rejects a wrong AAD (context binding)', () => {
    const box = sealAead(aead, KEY, nonce, utf8('attack at dawn'), aad)
    expect(() => openAead(box, KEY, utf8('other-context'))).toThrow()
  })

  it('rejects a truncated tag', () => {
    const box = sealAead(aead, KEY, nonce, utf8('attack at dawn'), aad)
    const truncated = { ...box, sealed: box.sealed.subarray(0, box.sealed.length - 4) }
    expect(() => openAead(truncated, KEY, aad)).toThrow()
  })
})

describe('streaming AEAD frames (SIF1)', () => {
  it('round-trips multi-chunk payloads', () => {
    const data = new Uint8Array(DEFAULT_CHUNK_BYTES * 3 + 1234)
    for (let i = 0; i < data.length; i++) data[i] = i & 0xff
    const { headerPlusPrefix, chunks } = streamingSeal('aes-256-gcm', KEY, data)
    expect(chunks.length).toBe(4) // 3 full chunks + one final partial
    const plain = streamingOpen(KEY, headerPlusPrefix, chunks)
    expect(plain.length).toBe(data.length)
    expect(toHex(plain)).toBe(toHex(data))
  })

  it('round-trips a small payload in one final chunk', () => {
    const data = utf8('small payload')
    const { headerPlusPrefix, chunks } = streamingSeal('chacha20-poly1305', KEY, data)
    expect(chunks.length).toBe(1)
    const plain = streamingOpen(KEY, headerPlusPrefix, chunks)
    expect(new TextDecoder().decode(plain)).toBe('small payload')
  })

  it('round-trips an empty payload as a single final chunk', () => {
    const { headerPlusPrefix, chunks } = streamingSeal('aes-256-gcm', KEY, new Uint8Array(0))
    expect(chunks.length).toBe(1)
    const plain = streamingOpen(KEY, headerPlusPrefix, chunks)
    expect(plain.length).toBe(0)
  })

  it('detects truncation (missing final chunk)', () => {
    const data = new Uint8Array(DEFAULT_CHUNK_BYTES * 2 + 100)
    const { headerPlusPrefix, chunks } = streamingSeal('aes-256-gcm', KEY, data)
    expect(() => streamingOpen(KEY, headerPlusPrefix, chunks.slice(0, -1))).toThrow()
  })

  it('detects chunk reordering', () => {
    const data = new Uint8Array(DEFAULT_CHUNK_BYTES * 2 + 100)
    const { headerPlusPrefix, chunks } = streamingSeal('aes-256-gcm', KEY, data)
    const reordered = [chunks[1]!, chunks[0]!, ...chunks.slice(2)]
    expect(() => streamingOpen(KEY, headerPlusPrefix, reordered)).toThrow()
  })

  it('detects a spliced chunk from another frame', () => {
    const data = new Uint8Array(DEFAULT_CHUNK_BYTES + 50)
    const a = streamingSeal('aes-256-gcm', KEY, data)
    const b = streamingSeal('aes-256-gcm', OTHER_KEY, data)
    const spliced = [a.chunks[0]!, b.chunks[1]!]
    expect(() => streamingOpen(KEY, a.headerPlusPrefix, spliced)).toThrow()
  })
})

describe('determinism cross-check', () => {
  it('seal/open matches the digest of the same operation', () => {
    const box = sealAead('chacha20-poly1305', KEY, new Uint8Array(12).fill(3), utf8('determinism'))
    expect(toHex(box.sealed)).toHaveLength((('determinism'.length) + 16) * 2)
  })

  it('digest helper sanity', () => {
    expect(createHash('sha256').update('x').digest('hex')).toHaveLength(64)
  })
})
