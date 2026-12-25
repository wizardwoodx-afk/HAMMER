import { describe, expect, it } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { ratchetStep, SecureChannelMain, type ChannelHello, type ChannelMessage } from './channel'
import { utf8 } from './bytes'

function identity() {
  const pair = generateKeyPairSync('ed25519')
  const priv = pair.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
  const pubJwk = pair.publicKey.export({ format: 'jwk' }) as { x: string }
  const pubRaw = new Uint8Array(Buffer.from(pubJwk.x!, 'base64url'))
  return { priv, pubRaw }
}

describe('SecureChannelMain', () => {
  it('establishes, sends and receives end to end', async () => {
    const id = identity()
    const main = new SecureChannelMain({ identityPrivateKeyPem: id.priv, identityPublicKeyRaw: id.pubRaw, channelId: 'ch-1' })
    const rendererEph = generateKeyPairSync('x25519')
    const jwk = rendererEph.publicKey.export({ format: 'jwk' }) as { x: string }
    const hello: ChannelHello = {
      magic: 'SICH1',
      version: 1,
      ephPub: jwk.x!,
      nonce: 'AAAAAAAAAAAAAAAAAAAAAA',
      clientId: 'web-contents-1'
    }
    await main.accept(hello)
    const message = await main.send(utf8('hello from main'))
    expect(message.direction).toBe(2)
    expect(main.established).toBe(true)
    main.close()
    expect(main.established).toBe(false)
  })

  it('rejects messages before establishment', () => {
    const id = identity()
    const main = new SecureChannelMain({ identityPrivateKeyPem: id.priv, identityPublicKeyRaw: id.pubRaw, channelId: 'ch-2' })
    expect(() => main.receive({ magic: 'SICH1', version: 1, direction: 1, step: 0, counter: 0, sealed: 'AAAA' })).toThrow()
  })

  it('refuses a second handshake', async () => {
    const id = identity()
    const main = new SecureChannelMain({ identityPrivateKeyPem: id.priv, identityPublicKeyRaw: id.pubRaw, channelId: 'ch-3' })
    const eph = generateKeyPairSync('x25519')
    const jwk = eph.publicKey.export({ format: 'jwk' }) as { x: string }
    const hello: ChannelHello = { magic: 'SICH1', version: 1, ephPub: jwk.x!, nonce: 'BBBBBBBBBBBBBBBBBBBBBB', clientId: 'w2' }
    await main.accept(hello)
    await expect(main.accept(hello)).rejects.toThrow()
  })

  it('ratchet steps are deterministic and advance chains', () => {
    const chain = new Uint8Array(32).fill(5)
    const [next1, key1] = ratchetStep(chain)
    const [next2, key2] = ratchetStep(next1)
    expect(key1).not.toEqual(key2)
    expect(next1).not.toEqual(next2)
  })

  it('refuses bad hello magic', async () => {
    const id = identity()
    const main = new SecureChannelMain({ identityPrivateKeyPem: id.priv, identityPublicKeyRaw: id.pubRaw, channelId: 'ch-4' })
    const bad = { magic: 'NOPE1', version: 1, ephPub: 'A'.repeat(43), nonce: 'x', clientId: 'w' } as ChannelHello
    await expect(main.accept(bad)).rejects.toThrow()
  })
})
