import { describe, expect, it, vi } from 'vitest'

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
import { libraryTools } from './library'

describe('chat tool set', () => {
  it('can read, create and convert documents, but reaches no shell and no workspace writes', () => {
    const tools = getBuiltinTools('chat')
    const names = tools.map((tool) => tool.name)

    expect(names).toContain('read_document')
    expect(names).toContain('create_document')
    expect(names).toContain('create_pdf')
    expect(names).toContain('convert_document')
    expect(names).not.toContain('write_file')

    /* The modes contract gives Self no shell: reading, research, browsing and
     * document artifacts are the mode; commands, terminals and workspace file
     * work belong to cowork. Narrowing, never loosening. */
    expect(names).not.toContain('run_command')
    expect(names).not.toContain('edit_file')
    expect(names).not.toContain('apply_changes')
    expect(names).not.toContain('apply_code_patch')
    expect(names).not.toContain('extract_archive')
  })

  it('gives cowork the full working set, with shell approval behaviour unchanged', () => {
    const tools = getBuiltinTools('cowork')
    const names = tools.map((tool) => tool.name)

    expect(names).toContain('run_command')
    expect(names).toContain('write_file')
    expect(names).toContain('apply_changes')

    const shell = tools.find((tool) => tool.name === 'run_command')
    expect(shell?.approval).toBe('always')
    expect(shell?.allowAlways).toBe(false)
    expect(shell?.risk).toBe('high')
  })
})

describe('the common sub-agent tool', () => {
  it('is offered in both modes, without a mode capability gate', () => {
    for (const mode of ['chat', 'cowork'] as const) {
      const tool = getBuiltinTools(mode).find((item) => item.name === 'delegate_to_subagent')
      expect(tool).toBeDefined()
      expect(tool?.requiresCapability).toBeUndefined()
      expect(tool?.approval).toBe('never')
    }
  })

  it('survives the core-only assembly in both modes', () => {
    for (const mode of ['chat', 'cowork'] as const) {
      const names = getBuiltinTools(mode, { tier: 'core' }).map((tool) => tool.name)
      expect(names).toContain('delegate_to_subagent')
    }
  })
})

describe('Craft app bridge', () => {
  it('offers the same Craft app tools in both modes', () => {
    for (const mode of ['chat', 'cowork'] as const) {
      const names = getBuiltinTools(mode).map((tool) => tool.name)
      expect(names).toContain('craft_apps_list')
      expect(names).toContain('craft_app_commands')
      expect(names).toContain('craft_app_run')
      expect(names).toContain('craft_app_convert')
      expect(names).toContain('craft_app_info')
      expect(names).toContain('craft_pdf')
      expect(names).toContain('craft_image')
    }
  })

  it('names DeckCraft in the presentation tool contract', () => {
    const deck = getBuiltinTools('chat').find((tool) => tool.name === 'create_presentation')
    expect(deck?.description).toMatch(/DeckCraft/)
    expect(deck?.description).toMatch(/pptx/i)
  })
})

describe('chat Library gate', () => {
  const libraryToolNames = new Set(libraryTools.map((tool) => tool.name))

  it('lets Chat route a Library draft through review', () => {
    const names = getBuiltinTools('chat').map((tool) => tool.name)

    expect(names).toContain('list_library_pages')
    expect(names).toContain('read_library_page')
    expect(names).toContain('review_library_page')
  })

  it('gives Chat no Library write that bypasses the review approval', () => {
    const chatTools = getBuiltinTools('chat')
    const libraryWrites = chatTools
      .filter((tool) => libraryToolNames.has(tool.name) && tool.sideEffect === 'write')
      .map((tool) => tool.name)

    // Only the review tool may result in a saved page; nothing else in Chat
    // can write a Library page.
    expect(libraryWrites).toEqual(['review_library_page'])

    const review = chatTools.find((tool) => tool.name === 'review_library_page')
    expect(review?.approval).toBe('always')
    expect(review?.allowAlways).toBe(false)
    expect(review?.risk).toBe('medium')
    expect(review?.approvalReview).toBeTypeOf('function')
  })

  it('keeps the full Library tool set available in cowork mode', () => {
    const names = getBuiltinTools('cowork').map((tool) => tool.name)

    for (const tool of libraryTools) {
      expect(names).toContain(tool.name)
    }
  })

  it('equips Self mode with cyclical loops, time-travel, and stealth browser tools', () => {
    const names = getBuiltinTools('chat').map((tool) => tool.name)

    expect(names).not.toContain('rsirals_time_travel_rewind')
    expect(names).toContain('rsirals_dual_ledger_status')
    expect(names).toContain('browser_task_controller_act')
    expect(names).toContain('browser_visual_act')
    expect(names).toContain('browser_stealth_search')
  })

  it('equips Cowork mode with full collaborative workspace, dual ledger, and stealth browser tools', () => {
    const names = getBuiltinTools('cowork').map((tool) => tool.name)

    expect(names).toContain('write_file')
    expect(names).toContain('run_command')
    expect(names).toContain('rsirals_dual_ledger_status')
    expect(names).toContain('browser_task_controller_act')
    expect(names).toContain('browser_stealth_search')
    expect(names).toContain('firecrawl_scrape_docs')
    expect(names).toContain('firecrawl_crawl_docs')
    expect(names).toContain('firecrawl_map_docs')
  })
})
