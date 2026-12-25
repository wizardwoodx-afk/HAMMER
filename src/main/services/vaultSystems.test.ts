/**
 * Vault Systems wiring: the lazy singletons open under the profile root with
 * keys from the ciphercore hierarchy, records survive a lock/unlock, the
 * conversation door runs a real establishment + sealed transcript, and a
 * locked hierarchy is reported honestly (never silently re-keyed).
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  root: `${process.env.TEMP ?? process.env.TMP ?? '.'}${process.platform === 'win32' ? '\\' : '/'}si-vault-systems-${process.pid}`,
  encryptionAvailable: true
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => h.root,
    setPath: vi.fn(),
    setName: vi.fn(),
    getVersion: () => '0.0.0-test'
  },
  safeStorage: {
    isEncryptionAvailable: () => h.encryptionAvailable,
    encryptString: (value: string) => Buffer.from(`sealed:${value}`, 'utf8'),
    decryptString: (buffer: Buffer) => {
      const text = Buffer.from(buffer).toString('utf8')
      if (!text.startsWith('sealed:')) throw new Error('invalid sealed value')
      return text.slice('sealed:'.length)
    }
  }
}))

import {
  ChatVaultError,
  ConversationChannel,
  PrekeyStore,
  acceptSession,
  generateChatIdentity,
  initialMessageFromJson,
  prekeyBundleToJson
} from './chatVault'
import {
  VaultSystemsError,
  conversationHistory,
  lockVaultSystems,
  sendConversationMessage,
  startConversation,
  vaultSystems
} from './vaultSystems'

afterEach(() => {
  lockVaultSystems()
  rmSync(join(h.root, 'vault-systems'), { recursive: true, force: true })
  rmSync(join(h.root, 'key-hierarchy'), { recursive: true, force: true })
  h.encryptionAvailable = true
})

afterAll(() => {
  rmSync(h.root, { recursive: true, force: true })
})

describe('vault systems wiring', () => {
  it('opens both vaults lazily under the profile root and keeps one instance each', async () => {
    const first = await vaultSystems()
    const second = await vaultSystems()
    expect(second.chatVault).toBe(first.chatVault)
    expect(second.fileVault).toBe(first.fileVault)
    expect(first.chatVault.rootDir).toBe(join(h.root, 'vault-systems', 'chat-vault'))
    expect(first.fileVault.rootDir).toBe(join(h.root, 'vault-systems', 'file-vault'))
  })

  it('seals and opens a workspace file, and the record survives a lock (same derived key)', async () => {
    const { fileVault } = await vaultSystems()
    const workspace = join(h.root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    const source = join(workspace, 'notes.txt')
    writeFileSync(source, 'hello sealed world', 'utf8')

    const sealed = await fileVault.uploadFile({ path: source })
    expect(sealed.status).toBe('sealed')
    if (sealed.status !== 'sealed') throw new Error('expected a sealed upload')

    lockVaultSystems()

    const reopened = await vaultSystems()
    const destination = join(workspace, 'opened.txt')
    const opened = await reopened.fileVault.downloadRecord(sealed.recordId, destination)
    expect(readFileSync(opened.path, 'utf8')).toBe('hello sealed world')
  })

  it('runs a real establishment and sealed transcript between two parties', async () => {
    const responderIdentity = generateChatIdentity()
    const responderPrekeys = new PrekeyStore()
    const bundle = responderPrekeys.buildBundle(responderIdentity)

    const started = await startConversation(prekeyBundleToJson(bundle))
    expect(started.sessionId).toMatch(/^[0-9a-f-]{36}$/)
    expect(started.safetyNumber).toMatch(/^\d{30}$/)
    expect(started.peerFingerprint).toMatch(/^[0-9a-f.]{35}$/)

    const accepted = acceptSession(
      responderIdentity,
      responderPrekeys,
      initialMessageFromJson(started.initialMessage)
    )
    const { chatVault } = await vaultSystems()
    const responderChannel = new ConversationChannel(accepted.session, chatVault)

    const sent = await sendConversationMessage(started.sessionId, 'hello peer')
    expect(sent.seq).toBe(0)
    expect(sent.messages).toBe(1)

    const history = conversationHistory(started.sessionId)
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({ direction: 'out', role: 'agent', text: 'hello peer' })

    const stored = await chatVault.readConversation(started.sessionId)
    expect(stored.records).toHaveLength(1)
    const received = await responderChannel.receiveWire(stored.records[0]!, { appendReceived: false })
    expect(received.content.text).toBe('hello peer')
  })

  it('reports a locked key hierarchy honestly instead of re-keying', async () => {
    await vaultSystems()
    lockVaultSystems()
    h.encryptionAvailable = false

    await expect(vaultSystems()).rejects.toMatchObject({ code: 'vault-systems/locked' })
    await expect(vaultSystems()).rejects.toBeInstanceOf(VaultSystemsError)
  })

  it('refuses an unknown conversation id with a typed error', () => {
    expect(() => conversationHistory('00000000-0000-7000-8000-000000000000')).toThrow(VaultSystemsError)
  })

  it('keeps transcript corruption typed through the vault facade', async () => {
    const { chatVault } = await vaultSystems()
    await expect(
      chatVault.readConversation('00000000-0000-7000-8000-000000000000')
    ).rejects.toBeInstanceOf(ChatVaultError)
  })
})
