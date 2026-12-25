import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ProgressiveToolDiscovery,
  selectToolsForTurn,
  toolsNamedInMessage,
  type TurnTool
} from './progressiveDiscovery'
import { evaluateGatedMerge } from '../subagents/gatedMerge'
import { ResearchAndProfileStore } from '../research/sourceLinkedResearch'

describe('ProgressiveToolDiscovery', () => {
  it('discovers relevant tools by query and tracks execution mode', () => {
    const disc = new ProgressiveToolDiscovery()
    disc.register({ name: 'read_file', category: 'fs', description: 'Read file', keywords: ['file', 'read'] })
    disc.register({ name: 'run_command', category: 'shell', description: 'Run shell', keywords: ['shell', 'exec'] })
    disc.setMode('goal')
    expect(disc.getMode()).toBe('goal')
    const hits = disc.discover('read file')
    expect(hits[0]?.name).toBe('read_file')
  })
})

/* The runtime wires this helper inside AgentRuntime.collectTools. A runtime-level
 * test was not added here: runtime.test.ts mocks the whole store/engine surface
 * and sits outside this file's scope, while the selection contract the runtime
 * delegates to is pure and covered below. */
describe('selectToolsForTurn', () => {
  const turnTools: TurnTool[] = [
    { name: 'read_file', description: 'Read a file from the workspace' },
    { name: 'write_file', description: 'Write a file into the workspace' },
    { name: 'run_command', description: 'Run a shell command' },
    { name: 'update_plan', description: 'Set the visible task plan' },
    { name: 'ask_user', description: 'Ask the user a question' },
    { name: 'run_checks', description: 'Run the project typecheck and tests' },
    { name: 'review_library_page', description: 'Review a library page draft' },
    { name: 'browser_open', description: 'Open a page in the browser' },
    { name: 'create_document', description: 'Create a document artifact' }
  ]

  it('keeps every always name, even when the query points elsewhere', () => {
    const kept = selectToolsForTurn(turnTools, 'open the browser', {
      always: ['read_file', 'ask_user']
    })
    expect(kept).toContain('read_file')
    expect(kept).toContain('ask_user')
    expect(kept).toContain('browser_open')
    expect(kept).not.toContain('create_document')
  })

  it('ignores always names the caller does not have and preserves the original order', () => {
    expect(selectToolsForTurn(turnTools, '', { always: ['missing_tool'] })).toEqual([])
    expect(selectToolsForTurn(turnTools, 'browser', { always: ['ask_user'] })).toEqual([
      'ask_user',
      'browser_open'
    ])
  })

  it('discovers tools by what the message is about', () => {
    const kept = selectToolsForTurn(turnTools, 'write a document artifact', { always: [] })
    expect(kept).toContain('create_document')
    expect(kept).not.toContain('browser_open')
  })

  it('caps query discoveries at the limit without dropping always names', () => {
    const kept = selectToolsForTurn(turnTools, 'file workspace', {
      always: ['ask_user'],
      limit: 1
    })
    expect(kept).toContain('ask_user')
    expect(kept.filter((name) => name !== 'ask_user')).toHaveLength(1)
  })

  it('keeps the goal workflow tools in goal mode', () => {
    const kept = selectToolsForTurn(turnTools, 'browser', { always: [], mode: 'goal' })
    expect(kept).toEqual(expect.arrayContaining(['update_plan', 'ask_user']))
    expect(kept).not.toContain('run_checks')
  })

  it('keeps the review workflow tools in review mode', () => {
    const kept = selectToolsForTurn(turnTools, 'nothing matching here', {
      always: [],
      mode: 'review'
    })
    expect(kept).toEqual(
      expect.arrayContaining(['run_checks', 'review_library_page', 'ask_user'])
    )
    expect(kept).not.toContain('update_plan')
  })

  it('standard mode keeps only always names and query matches', () => {
    expect(selectToolsForTurn(turnTools, 'nothing matching here', { always: [] })).toEqual([])
  })

  it('keeps a tool the message names verbatim', () => {
    const message = 'please run_checks after the edit'
    const named = toolsNamedInMessage(turnTools, message)
    expect(named).toContain('run_checks')
    expect(selectToolsForTurn(turnTools, message, { always: named })).toContain('run_checks')
  })

  it('discovers nothing from an empty query', () => {
    expect(selectToolsForTurn(turnTools, '   ', { always: ['read_file'] })).toEqual(['read_file'])
  })
})

describe('toolsNamedInMessage', () => {
  const tools = [
    { name: 'read_file' },
    { name: 'run_checks' },
    { name: 'browser_open' }
  ]

  it('matches case-insensitively at a snake_case boundary', () => {
    expect(toolsNamedInMessage(tools, 'use READ_FILE here')).toEqual(['read_file'])
    expect(toolsNamedInMessage(tools, 'then browser_open the page')).toEqual(['browser_open'])
  })

  it('does not read a name out of a longer word or a plural', () => {
    expect(toolsNamedInMessage(tools, 'read files from the folder')).toEqual([])
    expect(toolsNamedInMessage(tools, 'read_file_extra')).toEqual([])
    expect(toolsNamedInMessage(tools, 'my_read_file copy')).toEqual([])
  })
})

describe('evaluateGatedMerge', () => {
  it('blocks merge when any required gate fails', () => {
    const res = evaluateGatedMerge({
      agentId: 'coder-1',
      branchOrSlice: 'feat/auth',
      filesChanged: ['a.ts'],
      gates: [
        { gate: 'typecheck', passed: true },
        { gate: 'tests', passed: false, detail: '1 failed' }
      ]
    })
    expect(res.approved).toBe(false)
    expect(res.failedGates).toEqual(['tests'])
  })
})

describe('ResearchAndProfileStore', () => {
  it('stores source-linked findings and persistent browser profiles', async () => {
    const root = mkdtempSync(join(tmpdir(), 'si-research-store-'))
    try {
      const store = new ResearchAndProfileStore({ rootDir: root })
      await store.saveFinding('electron', 'IPC best practices', 'https://electronjs.org')
      await store.upsertProfile({ id: 'work', label: 'Work', userDataDir: join(root, 'work'), persistent: true })
      expect(await store.listFindings('electron')).toHaveLength(1)
      expect((await store.getProfile('work'))?.persistent).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
