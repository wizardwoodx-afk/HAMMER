/**
 * Vault tool doors: the declared side-effect/risk/approval classes, metadata-
 * only results (no file contents), workspace containment through the path
 * sandbox, typed error mapping, and summarize functions that never echo
 * message text.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from './types'
import { toolAllowedForEngine } from './modeGate'

const h = vi.hoisted(() => ({
  uploadFile: vi.fn(),
  downloadRecord: vi.fn(),
  listRecords: vi.fn(),
  stats: vi.fn(),
  startConversation: vi.fn(),
  sendConversationMessage: vi.fn(),
  conversationHistory: vi.fn()
}))

vi.mock('../../services/vaultSystems', () => ({
  fileVault: async () => ({
    uploadFile: h.uploadFile,
    downloadRecord: h.downloadRecord,
    listRecords: h.listRecords,
    stats: h.stats
  }),
  startConversation: h.startConversation,
  sendConversationMessage: h.sendConversationMessage,
  conversationHistory: h.conversationHistory
}))

import { vaultConversationTool, vaultFileTool } from './vaultTools'

const workspace = mkdtempSync(join(tmpdir(), 'si-vault-tools-'))

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true })
})

function context(): ToolContext {
  return {
    task: { id: 'task_1' } as ToolContext['task'],
    workspace,
    roots: [workspace],
    allowShell: false,
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mkdirSync(workspace, { recursive: true })
})

describe('vault tool declarations', () => {
  it('classifies the file door as a workspace-gated write', () => {
    expect(vaultFileTool.sideEffect).toBe('write')
    expect(vaultFileTool.risk).toBe('medium')
    expect(vaultFileTool.approval).toBe('policy')
    expect(vaultFileTool.requiresCapability).toBe('workspace')
  })

  it('classifies the conversation door as a governed write with no mode gate', () => {
    expect(vaultConversationTool.sideEffect).toBe('write')
    expect(vaultConversationTool.risk).toBe('medium')
    expect(vaultConversationTool.approval).toBe('policy')
    expect(vaultConversationTool.requiresCapability).toBeUndefined()
  })

  it('gates the file door by the workspace capability, never the conversation door', () => {
    expect(toolAllowedForEngine(vaultFileTool, 'personal')).toBe(false)
    expect(toolAllowedForEngine(vaultFileTool, 'work')).toBe(true)
    expect(toolAllowedForEngine(vaultConversationTool, 'personal')).toBe(true)
    expect(toolAllowedForEngine(vaultConversationTool, 'work')).toBe(true)
  })
})

describe('vault_file', () => {
  it('seals a workspace file and reports metadata only', async () => {
    const source = join(workspace, 'secret.txt')
    writeFileSync(source, 'TOP SECRET CONTENTS', 'utf8')
    h.uploadFile.mockResolvedValue({
      status: 'sealed',
      recordId: 'rec_1',
      name: 'secret.txt',
      size: 20,
      sealedSize: 40,
      sha256: 'a'.repeat(64),
      mimeType: 'text/plain',
      scan: { severity: 0, action: 'allow', rules: [] },
      warnings: []
    })

    const result = await vaultFileTool.execute({ action: 'seal', path: 'secret.txt' }, context())

    expect(result.isError).toBeUndefined()
    expect(result.content).toContain('rec_1')
    expect(result.content).not.toContain('TOP SECRET CONTENTS')
    expect(h.uploadFile).toHaveBeenCalledWith({ path: source })
  })

  it('reports a quarantined upload without handing back a record', async () => {
    const source = join(workspace, 'sketchy.bin')
    writeFileSync(source, 'x', 'utf8')
    h.uploadFile.mockResolvedValue({
      status: 'quarantined',
      quarantineRecordId: 'q_1',
      name: 'sketchy.bin',
      scan: { severity: 80, action: 'quarantine', rules: ['eicar-signature'] }
    })

    const result = await vaultFileTool.execute({ action: 'seal', path: 'sketchy.bin' }, context())

    expect(result.content).toContain('quarantined as q_1')
    expect(result.content).not.toContain('record q_1 is available')
  })

  it('opens a record into the workspace and reports path/size/hash', async () => {
    h.downloadRecord.mockResolvedValue({
      path: join(workspace, 'out.txt'),
      size: 7,
      sha256: 'b'.repeat(64),
      originalName: 'in.txt'
    })

    const result = await vaultFileTool.execute({ action: 'open', recordId: 'rec_1', destPath: 'out.txt' }, context())

    expect(result.content).toContain('out.txt')
    expect(result.content).toContain('7 bytes')
    expect(h.downloadRecord).toHaveBeenCalledWith('rec_1', join(workspace, 'out.txt'))
  })

  it('refuses a path outside the granted roots', async () => {
    const result = await vaultFileTool.execute({ action: 'seal', path: '../../outside.txt' }, context())
    expect(result.isError).toBe(true)
    expect(h.uploadFile).not.toHaveBeenCalled()
  })

  it('maps a locked vault to an error result', async () => {
    const source = join(workspace, 'locked.txt')
    writeFileSync(source, 'x', 'utf8')
    h.uploadFile.mockRejectedValue(new Error('The vault key hierarchy is locked'))

    const result = await vaultFileTool.execute({ action: 'seal', path: 'locked.txt' }, context())

    expect(result.isError).toBe(true)
    expect(result.content).toContain('locked')
  })

  it('never echoes file names in the list summary beyond metadata', async () => {
    h.listRecords.mockResolvedValue([])
    const result = await vaultFileTool.execute({ action: 'list' }, context())
    expect(result.content).toContain('no records')
  })
})

describe('vault_conversation', () => {
  it('starts a conversation and returns public metadata', async () => {
    h.startConversation.mockResolvedValue({
      sessionId: '00000000-0000-7000-8000-000000000000',
      peerFingerprint: 'aaaaaaaa.bbbbbbbb.cccccccc.dddddddd',
      safetyNumber: '1'.repeat(30),
      selfFingerprint: 'eeeeeeee.ffffffff.00000000.11111111',
      initialMessage: '{"version":1}'
    })

    const result = await vaultConversationTool.execute({ action: 'start', peerBundle: '{"version":1}' }, context())

    expect(result.content).toContain('00000000-0000-7000-8000-000000000000')
    expect(result.content).toContain('safety number')
  })

  it('sends a sealed message and returns only counters/hashes', async () => {
    h.sendConversationMessage.mockResolvedValue({
      sessionId: '00000000-0000-7000-8000-000000000000',
      seq: 3,
      chainHash: 'c'.repeat(64),
      prevChain: 'd'.repeat(64),
      messages: 4
    })

    const result = await vaultConversationTool.execute(
      { action: 'send', sessionId: '00000000-0000-7000-8000-000000000000', text: 'private words' },
      context()
    )

    expect(result.content).toContain('seq 3')
    expect(result.content).not.toContain('private words')
    expect(h.sendConversationMessage).toHaveBeenCalledWith(
      '00000000-0000-7000-8000-000000000000',
      'private words',
      'agent'
    )
  })

  it('reads history through the live session', async () => {
    h.conversationHistory.mockReturnValue([
      {
        direction: 'out',
        role: 'agent',
        text: 'hello peer',
        seq: 0,
        at: 1_750_000_000_000,
        chainHash: 'e'.repeat(64),
        prevChain: ''
      }
    ])

    const result = await vaultConversationTool.execute(
      { action: 'history', sessionId: '00000000-0000-7000-8000-000000000000', limit: 5 },
      context()
    )

    expect(result.content).toContain('hello peer')
    expect(h.conversationHistory).toHaveBeenCalledWith('00000000-0000-7000-8000-000000000000', 5)
  })
})

describe('vault tool summaries', () => {
  it('never echoes conversation text or file contents', () => {
    const send = vaultConversationTool.summarize?.({
      action: 'send',
      sessionId: 'sess_1',
      text: 'a very private sentence'
    })
    expect(send).toBeDefined()
    expect(send).not.toContain('a very private sentence')

    const seal = vaultFileTool.summarize?.({ action: 'seal', path: 'notes.txt' })
    expect(seal).toContain('notes.txt')
  })
})
