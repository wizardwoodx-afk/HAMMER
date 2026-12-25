import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  browserActTool,
  browserOpenTool,
  browserSearchTool,
  browserTools
} from './proceederBrowserTools'
import type { ToolContext } from './types'
import {
  ProceederService,
  initProceederService,
  resetProceederService
} from '../../services/proceeder'
import {
  FakeHeadedHost,
  FakeHeadless
} from '../../services/proceeder/browser/fakeBrowser'
import type { ActuatorPort, PlannerProvider, ScreenFrame } from '@shared/proceeder/core'

const tempDirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'proceeder-browser-tools-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  resetProceederService()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function fakeActuator(): ActuatorPort {
  let shots = 0
  const frame = (): ScreenFrame => {
    shots += 1
    return {
      id: `frame-${shots}`,
      width: 800,
      height: 600,
      png: new Uint8Array([shots]),
      hash: `hash-${shots}`,
      takenAt: Date.now()
    }
  }
  return {
    screenshot: async () => frame(),
    windows: async () => [{ title: 'Test Window', pid: 123, x: 0, y: 0, w: 800, h: 600 }],
    focusWindow: async () => undefined,
    click: async () => undefined,
    type: async () => undefined,
    hotkey: async () => undefined,
    scroll: async () => undefined,
    drag: async () => undefined,
    movePointer: async () => undefined
  }
}

function fakePlanner(): PlannerProvider {
  return {
    id: 'fake-planner',
    async *plan(): AsyncIterable<string> {
      yield 'DONE "ok"\n'
    }
  }
}

async function initServiceWithBrowser(opts?: {
  confirmer?: { confirm(req: { kind: string }): Promise<boolean> }
  withBrowser?: boolean
}): Promise<{ service: ProceederService; headless: FakeHeadless; headed: FakeHeadedHost }> {
  const dir = await tempDir()
  const headless = new FakeHeadless()
  const headed = new FakeHeadedHost()
  const service = new ProceederService({
    actuator: fakeActuator(),
    plannerFor: () => fakePlanner(),
    settingsPath: join(dir, 'settings.json'),
    journalFile: join(dir, 'journal.jsonl'),
    ...(opts?.confirmer ? { confirmer: opts.confirmer } : {}),
    ...(opts?.withBrowser === false
      ? {}
      : { browserHeadless: headless, browserHeaded: headed })
  })
  initProceederService(service)
  return { service, headless, headed }
}

function fakeCtx(workspace: string): ToolContext {
  return {
    task: { id: 'task-1' },
    workspace,
    roots: [workspace],
    addArtifact: async () => null,
    toast: () => undefined,
    setPlan: () => undefined
  }
}

describe('browser tools metadata', () => {
  it('registers search/open/act with the required risk/approval shape', () => {
    expect(browserTools.map((t) => t.name)).toEqual([
      'proceeder_browser_search',
      'proceeder_browser_open',
      'proceeder_browser_act'
    ])
    expect(browserSearchTool.sideEffect).toBe('read')
    expect(browserSearchTool.risk).toBe('low')
    expect(browserSearchTool.approval).toBe('never')
    expect(browserOpenTool.sideEffect).toBe('read')
    expect(browserOpenTool.approval).toBe('never')
    expect(browserActTool.sideEffect).toBe('execute')
    expect(browserActTool.risk).toBe('high')
    expect(browserActTool.approval).toBe('always')
    expect(browserActTool.description).toMatch(/password/i)
    expect(browserSearchTool.description).toMatch(/never logs in/i)
    expect(browserActTool.description).toMatch(/batch/i)
  })

  it('browser_act schema: batch validation (max 20, enums, action-or-actions)', () => {
    const schema = browserActTool.schema
    expect(schema).toBeDefined()
    const parse = (value: unknown) => schema?.parse(value)
    // Single act still validates.
    expect(parse({ action: 'click', ref: 'e0' })).toMatchObject({ action: 'click', ref: 'e0' })
    expect(parse({ action: 'press', ref: 'e0', key: 'Enter' })).toMatchObject({ action: 'press' })
    // Batch-only (no top-level action) validates.
    expect(
      parse({
        actions: [
          { action: 'fill', ref: 'e0', value: 'x' },
          { action: 'press', key: 'Enter' }
        ]
      })
    ).toMatchObject({ actions: [{ action: 'fill' }, { action: 'press', key: 'Enter' }] })
    // Neither action nor actions fails.
    expect(() => parse({})).toThrow()
    // Batch bounds and enums fail.
    expect(() =>
      parse({
        actions: Array.from({ length: 21 }, () => ({ action: 'click', ref: 'e0' }))
      })
    ).toThrow()
    expect(() => parse({ actions: [] })).toThrow()
    expect(() => parse({ actions: [{ action: 'hover', ref: 'e0' }] })).toThrow()
    expect(() => parse({ action: 'hover', ref: 'e0' })).toThrow()
  })
})

describe('browser tools behavior', () => {
  it('browser_search returns formatted results and never touches headed', async () => {
    const { headless, headed } = await initServiceWithBrowser()
    const workspace = await tempDir()
    const result = await browserSearchTool.execute({ query: 'proceeder docs' }, fakeCtx(workspace))
    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('Proceeder home')
    expect(result.content).toContain('example.com/proceeder')
    expect(result.content).toContain('duckduckgo')
    expect(headless.searchCalls).toHaveLength(1)
    expect(headed.calls).toEqual([])
  })

  it('browser_open reads headless by default and headed when interactive', async () => {
    const { headless, headed } = await initServiceWithBrowser()
    const workspace = await tempDir()
    const ctx = fakeCtx(workspace)
    const read = await browserOpenTool.execute({ url: 'https://example.com/proceeder' }, ctx)
    expect(read.isError).toBeFalsy()
    expect(read.content).toContain('Proceeder home')
    expect(read.content).toContain('[e0] searchbox: Search')
    expect(headless.openCalls).toEqual(['https://example.com/proceeder'])
    expect(headed.calls).toEqual([])

    const interactive = await browserOpenTool.execute(
      { url: 'https://example.com/app', interactive: true },
      ctx
    )
    expect(interactive.isError).toBeFalsy()
    expect(interactive.content).toContain('Example app')
    expect(headed.openCalls).toEqual(['https://example.com/app'])
    expect(headless.openCalls).toHaveLength(1)
  })

  it('browser_act fills a normal field and never echoes the value', async () => {
    const { headed } = await initServiceWithBrowser()
    const workspace = await tempDir()
    const ctx = fakeCtx(workspace)
    await browserOpenTool.execute({ url: 'https://example.com/app', interactive: true }, ctx)
    const secretValue = 'quarterly-budget-12345-fill'
    const result = await browserActTool.execute(
      { action: 'fill', ref: 'e0', value: secretValue },
      ctx
    )
    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('Filled element e0')
    expect(result.content).not.toContain(secretValue)
    expect(headed.actCalls).toEqual([{ action: 'fill', ref: 'e0', value: secretValue }])
    // Summaries never carry the value either.
    expect(browserActTool.summarize?.({ action: 'fill', ref: 'e0', value: secretValue })).not.toContain(
      secretValue
    )
  })

  it('browser_act on a password field returns a handoff tool error, never actuates', async () => {
    const { headed } = await initServiceWithBrowser({
      confirmer: { confirm: async () => true }
    })
    const workspace = await tempDir()
    const ctx = fakeCtx(workspace)
    await browserOpenTool.execute({ url: 'https://example.com/login', interactive: true }, ctx)
    const result = await browserActTool.execute(
      { action: 'fill', ref: 'e1', value: 'hunter2-do-not-type' },
      ctx
    )
    expect(result.isError).toBe(true)
    expect(result.content).toMatch(/visible browser window/i)
    expect(result.content).not.toContain('hunter2-do-not-type')
    expect(headed.actCalls).toEqual([])
  })

  it('browser_act pay submit is blocked without confirmer approval (service default deny)', async () => {
    const { headed } = await initServiceWithBrowser()
    const workspace = await tempDir()
    const ctx = fakeCtx(workspace)
    await browserOpenTool.execute({ url: 'https://example.com/checkout', interactive: true }, ctx)
    const result = await browserActTool.execute({ action: 'submit', ref: 'e2' }, ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toMatch(/denied/i)
    expect(headed.actCalls).toEqual([])
  })

  it('browser_act batch runs entries in order and never echoes fill values', async () => {
    const { service, headed } = await initServiceWithBrowser()
    const workspace = await tempDir()
    const ctx = fakeCtx(workspace)
    await browserOpenTool.execute({ url: 'https://example.com/app', interactive: true }, ctx)
    const secretValue = 'batch-fill-secret-4242'
    const result = await browserActTool.execute(
      {
        actions: [
          { action: 'fill', ref: 'e0', value: secretValue },
          { action: 'press', ref: 'e0', key: 'Enter' },
          { action: 'click', ref: 'e4' }
        ]
      },
      ctx
    )
    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('batch of 3 actions (fill, press, click)')
    expect(result.content).not.toContain(secretValue)
    expect(headed.batchCalls).toEqual([
      [
        { action: 'fill', ref: 'e0', value: secretValue },
        { action: 'press', ref: 'e0', key: 'Enter' },
        { action: 'click', ref: 'e4' }
      ]
    ])
    expect(headed.actCalls).toEqual([])
    expect(service.status().browser.acts).toBe(3)
    // Batch summaries never carry fill values either.
    expect(
      browserActTool.summarize?.({ actions: [{ action: 'fill', ref: 'e0', value: secretValue }] })
    ).not.toContain(secretValue)
    expect(
      browserActTool.summarize?.({ actions: [{ action: 'fill', ref: 'e0', value: secretValue }] })
    ).toContain('batch of 1')
  })

  it('browser_act batch with a password entry blocks ALL entries (zero execution)', async () => {
    const { headed } = await initServiceWithBrowser({
      confirmer: { confirm: async () => true }
    })
    const workspace = await tempDir()
    const ctx = fakeCtx(workspace)
    await browserOpenTool.execute({ url: 'https://example.com/login', interactive: true }, ctx)
    const result = await browserActTool.execute(
      {
        actions: [
          { action: 'fill', ref: 'e0', value: 'safe-search-text' },
          { action: 'fill', ref: 'e1', value: 'pw-batch-secret-9' }
        ]
      },
      ctx
    )
    expect(result.isError).toBe(true)
    expect(result.content).toMatch(/visible browser window/i)
    expect(result.content).not.toContain('pw-batch-secret-9')
    expect(headed.batchCalls).toEqual([])
    expect(headed.actCalls).toEqual([])
  })

  it('browser_act batch pay submit is blocked without confirmer approval (zero execution)', async () => {
    const { headed } = await initServiceWithBrowser()
    const workspace = await tempDir()
    const ctx = fakeCtx(workspace)
    await browserOpenTool.execute({ url: 'https://example.com/checkout', interactive: true }, ctx)
    const result = await browserActTool.execute(
      {
        actions: [
          { action: 'fill', ref: 'e4', value: 'note text' },
          { action: 'submit', ref: 'e2' }
        ]
      },
      ctx
    )
    expect(result.isError).toBe(true)
    expect(result.content).toMatch(/denied/i)
    expect(headed.batchCalls).toEqual([])
    expect(headed.actCalls).toEqual([])
  })

  it('status browser counts track completed browser operations', async () => {
    const { service } = await initServiceWithBrowser()
    const workspace = await tempDir()
    const ctx = fakeCtx(workspace)
    expect(service.status().browser).toEqual({ searches: 0, opens: 0, acts: 0 })
    await browserSearchTool.execute({ query: 'counts' }, ctx)
    await browserOpenTool.execute({ url: 'https://example.com/app', interactive: true }, ctx)
    await browserActTool.execute({ action: 'fill', ref: 'e0', value: 'typed' }, ctx)
    const status = service.status()
    expect(status.browser).toEqual({ searches: 1, opens: 1, acts: 1 })
    expect(JSON.stringify(status)).not.toContain('typed')
  })

  it('surfaces an uninitialized service as a tool error, never a crash', async () => {
    resetProceederService()
    const workspace = await tempDir()
    const ctx = fakeCtx(workspace)
    for (const result of [
      await browserSearchTool.execute({ query: 'x' }, ctx),
      await browserOpenTool.execute({ url: 'https://example.com/' }, ctx),
      await browserActTool.execute({ action: 'click', ref: 'e0' }, ctx)
    ]) {
      expect(result.isError).toBe(true)
      expect(result.content).toMatch(/not initialized/i)
    }
  })

  it('surfaces an unwired browser tier as a typed tool error, never a crash', async () => {
    await initServiceWithBrowser({ withBrowser: false })
    const workspace = await tempDir()
    const ctx = fakeCtx(workspace)
    const search = await browserSearchTool.execute({ query: 'x' }, ctx)
    expect(search.isError).toBe(true)
    expect(search.content).toMatch(/browser tier is not wired/i)
    const open = await browserOpenTool.execute({ url: 'https://example.com/' }, ctx)
    expect(open.isError).toBe(true)
    expect(open.content).toMatch(/not wired/i)
    const act = await browserActTool.execute({ action: 'click', ref: 'e0' }, ctx)
    expect(act.isError).toBe(true)
    expect(act.content).toMatch(/not wired/i)
  })
})
