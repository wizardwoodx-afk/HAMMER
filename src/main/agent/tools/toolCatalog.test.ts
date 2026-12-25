import { describe, it, expect, vi } from 'vitest'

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

import {
  getBuiltinTools,
  CAPABILITY_GROUPS,
  filterToolsByCapabilities,
  requestCapabilityTool
} from './index'
import type { ToolContext } from './types'

describe('Two-Tier Tool Catalog & Needs-Based Dispatch', () => {
  it('covers all capability groups in the catalog', () => {
    const groupKeys = Object.keys(CAPABILITY_GROUPS)
    expect(groupKeys).toContain('core')
    expect(groupKeys).toContain('coding')
    expect(groupKeys).toContain('browser')
    expect(groupKeys).toContain('documents')
    expect(groupKeys).toContain('studio')
    expect(groupKeys).toContain('enterprise')
    expect(groupKeys).toContain('governance')
    expect(groupKeys).toContain('worker')
    expect(groupKeys).toContain('automation')
  })

  it('Tier 1 (core) returns a small focused toolbelt of ~18 tools', () => {
    const coreTools = getBuiltinTools('cowork', { tier: 'core' })
    const names = coreTools.map((t) => t.name)

    expect(coreTools.length).toBeLessThanOrEqual(20)
    expect(names).toContain('list_files')
    expect(names).toContain('read_file')
    expect(names).toContain('write_file')
    expect(names).toContain('run_command')
    expect(names).toContain('update_plan')
    expect(names).toContain('request_capability')

    // Specialized tools should not be in core
    expect(names).not.toContain('browser_open')
    expect(names).not.toContain('create_presentation')
    expect(names).not.toContain('erpnext_query')
    expect(names).not.toContain('studio_compose_image')
    expect(names).not.toContain('rsirals_query_belief')
  })

  it('activating an on-demand group augments the core surface with only that group', () => {
    const coreAndBrowser = getBuiltinTools('cowork', {
      tier: 'core',
      activeGroups: ['browser']
    })
    const names = coreAndBrowser.map((t) => t.name)

    // Has core tools
    expect(names).toContain('read_file')

    // Has browser tools
    expect(names).toContain('browser_open')
    expect(names).toContain('browser_click')
    expect(names).toContain('browser_extract')

    // Does NOT have coding, enterprise, or documents tools
    expect(names).not.toContain('apply_code_patch')
    expect(names).not.toContain('erpnext_query')
    expect(names).not.toContain('create_presentation')
  })

  it('filterToolsByCapabilities extracts only tools within specified groups', () => {
    const allTools = getBuiltinTools('cowork')
    const codingTools = filterToolsByCapabilities(allTools, ['coding'])
    const codingNames = codingTools.map((t) => t.name)

    expect(codingNames).toContain('apply_code_patch')
    expect(codingNames).toContain('outline_symbols')
    expect(codingNames).not.toContain('browser_open')
    expect(codingNames).not.toContain('run_command')
  })

  it('request_capability tool lists catalog groups and activates a group', async () => {
    const mockContext: ToolContext = {
      workspace: '/test/workspace',
      task: {
        id: 't-test-cat',
        title: 'Catalog test',
        mode: 'cowork',
        status: 'running',
        permissionMode: 'auto',
        folders: [],
        messages: [],
        steps: [],
        plan: [],
        artifacts: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      } as unknown as ToolContext['task'],
      roots: ['/test/workspace'],
      allowShell: true,
      addArtifact: vi.fn().mockResolvedValue(null),
      setBrowser: vi.fn(),
      setPlan: vi.fn(),
      toast: vi.fn()
    }

    // List action
    const listResult = await requestCapabilityTool.execute({ action: 'list' }, mockContext)
    expect(listResult.content).toContain('Available Capability Groups in Catalog')
    expect(listResult.content).toContain('coding')
    expect(listResult.content).toContain('browser')

    // Activate action
    const activateResult = await requestCapabilityTool.execute(
      { action: 'activate', group: 'documents' },
      mockContext
    )
    expect(activateResult.content).toContain('Capability group "Office & Document Generation" (documents) activated')
    expect(activateResult.content).toContain('create_document')
  })
})
