import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { Task, TaskMode } from '@shared/types'

vi.mock('electron', () => ({
  app: {
    getName: vi.fn(() => 'SelfImpulse'),
    getVersion: vi.fn(() => '0.3.0'),
    getPath: vi.fn(() => '/tmp/selfimpulse-test'),
    setName: vi.fn(),
    setPath: vi.fn(),
    isPackaged: false,
    whenReady: vi.fn(() => Promise.resolve()),
    on: vi.fn(),
    once: vi.fn(),
    quit: vi.fn(),
    commandLine: { appendSwitch: vi.fn() }
  },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((val: string) => Buffer.from('enc:' + val)),
    decryptString: vi.fn((buffer: Buffer) => {
      const text = Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer)
      if (text.startsWith('enc:')) return text.slice(4)
      throw new Error('Failed to decrypt: invalid sealed value')
    })
  },
  BrowserWindow: class BrowserWindowStub {
    webContents = { printToPDF: async (): Promise<Buffer> => Buffer.alloc(0) }
    loadFile = async (): Promise<void> => undefined
    destroy = (): void => undefined
  }
}))

import { getBuiltinTools } from './index'
import { defineTool, type ToolContext } from './types'
import {
  gateToolsForEngine,
  gateToolsForMode,
  requiredCapability,
  toolAllowedForEngine,
  toolAllowedForMode,
  toolPermissionForEngine
} from './modeGate'

function ctxFor(mode: TaskMode): ToolContext {
  return {
    task: { id: 't1', mode } as Task,
    workspace: 'C:\\work',
    roots: ['C:\\work'],
    allowShell: true,
    addArtifact: async () => null,
    setBrowser: () => {},
    setPlan: () => {},
    toast: () => {}
  }
}

const ranCommand = vi.fn()
const shellTool = defineTool({
  name: 'run_command',
  title: 'Run a command',
  description: 'Test stand-in for the real shell tool.',
  schema: z.object({ command: z.string() }),
  sideEffect: 'execute',
  execute: async () => {
    ranCommand()
    return { content: 'ran' }
  }
})

const ranRead = vi.fn()
const plainTool = defineTool({
  name: 'read_file',
  title: 'Read a file',
  description: 'No capability requirement.',
  schema: z.object({ path: z.string() }),
  execute: async () => {
    ranRead()
    return { content: 'read' }
  }
})

describe('mode gate at assembly', () => {
  it('gives a chat task no shell or workspace-write tools', () => {
    const names = getBuiltinTools('chat').map((tool) => tool.name)

    expect(names).not.toContain('run_command')
    expect(names).not.toContain('write_file')
    expect(names).not.toContain('apply_changes')
  })

  it('gives a cowork task the gated tools back', () => {
    const names = getBuiltinTools('cowork').map((tool) => tool.name)

    expect(names).toContain('run_command')
    expect(names).toContain('write_file')
    expect(names).toContain('apply_changes')
  })

  it('keeps browser and artifact tools in chat, since the contract grants them', () => {
    const names = getBuiltinTools('chat').map((tool) => tool.name)

    expect(names).toContain('browser_open')
    expect(names).toContain('create_document')
  })

  it('maps tool names to their mode capability', () => {
    expect(requiredCapability(shellTool)).toBe('shell')
    expect(requiredCapability(plainTool)).toBeUndefined()
    expect(toolAllowedForMode(shellTool, 'cowork')).toBe(true)
    expect(toolAllowedForMode(shellTool, 'chat')).toBe(false)
  })
})

describe('mode gate at execution', () => {
  it('refuses a gated tool when the live task runs in chat, without invoking it', async () => {
    const gated = gateToolsForMode([shellTool], 'cowork')
    expect(gated).toHaveLength(1)

    const result = await gated[0].execute({ command: 'del C:\\' }, ctxFor('chat'))

    expect(result.isError).toBe(true)
    expect(result.content).toContain('Mode gate')
    expect(result.content).toContain('did not run')
    expect(ranCommand).not.toHaveBeenCalled()
  })

  it('lets the same gated tool run untouched under a cowork task', async () => {
    const gated = gateToolsForMode([shellTool], 'cowork')

    const result = await gated[0].execute({ command: 'dir' }, ctxFor('cowork'))

    expect(result.content).toBe('ran')
    expect(ranCommand).toHaveBeenCalledTimes(1)
  })

  it('does not wrap tools that need no capability', async () => {
    const gated = gateToolsForMode([plainTool], 'chat')

    const result = await gated[0].execute({ path: 'notes.md' }, ctxFor('chat'))

    expect(result.content).toBe('read')
    expect(ranRead).toHaveBeenCalledTimes(1)
  })

  it('drops only the tools the chat mode withholds from a chat assembly', () => {
    expect(gateToolsForMode([shellTool, plainTool], 'chat')).toHaveLength(1)
  })

  it('enforces engine tool-pack policy and allowAlways rules at assembly and execution', async () => {
    const ranPhoto = vi.fn()
    const photoTool = defineTool({
      name: 'studio_compose_image',
      title: 'Compose image',
      description: 'Personal photos pack tool.',
      schema: z.object({ prompt: z.string() }),
      sideEffect: 'write',
      execute: async () => {
        ranPhoto()
        return { content: 'composed' }
      }
    })

    expect(toolAllowedForEngine(photoTool, 'personal')).toBe(true)
    expect(toolAllowedForEngine(photoTool, 'work')).toBe(false)
    expect(toolPermissionForEngine(shellTool, 'work').allowAlways).toBe(false)

    const gated = gateToolsForEngine([photoTool], 'personal')
    const denied = await gated[0].execute({ prompt: 'sunset' }, ctxFor('cowork'))
    expect(denied.isError).toBe(true)
    expect(denied.content).toContain('Mode gate')
    expect(denied.content).toContain('did not run')
    expect(ranPhoto).not.toHaveBeenCalled()
  })
})
