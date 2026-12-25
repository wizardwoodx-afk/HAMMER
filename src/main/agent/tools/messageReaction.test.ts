import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task } from '@shared/types'
import type { ToolContext } from './types'

/* The tool's allow-list is the profile's configured set, read from the
   reaction-set store. The store has its own suite against real temp dirs
   (services/reactionSet.test.ts); here the boundary is mocked so the tool's
   own rules are what is under test. */
const { getReactionSet } = vi.hoisted(() => ({
  getReactionSet: vi.fn<() => Promise<{ reactions: string[]; quick: string[] }>>(async () => ({
    reactions: ['👍', '✅', '🦄'],
    quick: ['👍', '✅', '🦄']
  }))
}))
vi.mock('../../services/reactionSet', () => ({ reactionSet: { get: getReactionSet } }))

import { getBuiltinTools } from './index'
import { messageReactionTools, reactToMessageTool } from './messageReaction'

function taskWith(messages: Task['messages'], id = 'task-1'): Task {
  return {
    id,
    title: 'Session',
    objective: '',
    mode: 'chat',
    status: 'running',
    permissionMode: 'manual',
    messages,
    steps: [],
    plan: [],
    artifacts: [],
    folders: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z'
  } as unknown as Task
}

function makeCtx(task: Task): ToolContext {
  return {
    task,
    workspace: '.',
    roots: [],
    allowShell: false,
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined
  } as unknown as ToolContext
}

beforeEach(() => {
  getReactionSet.mockResolvedValue({ reactions: ['👍', '✅', '🦄'], quick: ['👍', '✅', '🦄'] })
})

describe('react_to_message tool', () => {
  it('reacts as the agent with a configured emoji, recording the author', async () => {
    const task = taskWith([{ id: 'm1', role: 'user', content: 'shipped it', createdAt: 'x' }])
    const result = await reactToMessageTool.execute(
      { messageId: 'm1', emoji: '✅', note: 'work is done' },
      makeCtx(task)
    )
    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('✅')
    expect(result.content).toContain('work is done')
    expect(task.messages[0].reactions).toEqual(['✅'])
    expect(task.messages[0].reactionAuthors).toEqual({ '✅': 'agent' })
  })

  it("accepts a custom emoji the person added to their set", async () => {
    getReactionSet.mockResolvedValue({ reactions: ['🦄', '👍'], quick: ['🦄'] })
    const task = taskWith([{ id: 'm1', role: 'assistant', content: 'magic', createdAt: 'x' }])
    const result = await reactToMessageTool.execute({ messageId: 'm1', emoji: '🦄' }, makeCtx(task))
    expect(result.isError).toBeFalsy()
    expect(task.messages[0].reactions).toEqual(['🦄'])
    expect(task.messages[0].reactionAuthors).toEqual({ '🦄': 'agent' })
  })

  it("refuses an emoji outside the configured set and names the set", async () => {
    const task = taskWith([{ id: 'm1', role: 'user', content: 'hi', createdAt: 'x' }])
    const result = await reactToMessageTool.execute({ messageId: 'm1', emoji: '🎉' }, makeCtx(task))
    expect(result.isError).toBe(true)
    expect(result.content).toContain('not in the person')
    expect(result.content).toContain('👍')
    expect(task.messages[0].reactions).toBeUndefined()
  })

  it('toggles the same reaction off instead of stacking it', async () => {
    const task = taskWith([{ id: 'm1', role: 'assistant', content: 'done', createdAt: 'x' }])
    const ctx = makeCtx(task)
    await reactToMessageTool.execute({ messageId: 'm1', emoji: '👍' }, ctx)
    await reactToMessageTool.execute({ messageId: 'm1', emoji: '👍' }, ctx)
    expect(task.messages[0].reactions).toBeUndefined()
    expect(task.messages[0].reactionAuthors).toBeUndefined()
  })

  it('accepts one emoji at the schema and refuses text or several emoji', () => {
    const schema = reactToMessageTool.schema!
    for (const emoji of ['👍', '🦄', '❤️', '👨‍👩‍👧']) {
      expect(schema.safeParse({ messageId: 'm1', emoji }).success).toBe(true)
    }
    for (const emoji of ['hello', '👍a', '👍🎉', '', '1']) {
      expect(schema.safeParse({ messageId: 'm1', emoji }).success).toBe(false)
    }
    expect(schema.safeParse({ emoji: '👍' }).success).toBe(false)
  })

  it('refuses an unknown message, a hidden message, and a message from another session', async () => {
    const other = taskWith(
      [{ id: 'other-msg', role: 'user', content: 'elsewhere', createdAt: 'x' }],
      'task-other'
    )
    const task = taskWith([
      { id: 'm1', role: 'user', content: 'here', createdAt: 'x' },
      { id: 'hidden-1', role: 'assistant', content: 'internal', hidden: true, createdAt: 'x' }
    ])
    const ctx = makeCtx(task)

    const missing = await reactToMessageTool.execute({ messageId: 'nope', emoji: '👍' }, ctx)
    expect(missing.isError).toBe(true)

    const hidden = await reactToMessageTool.execute({ messageId: 'hidden-1', emoji: '👍' }, ctx)
    expect(hidden.isError).toBe(true)

    const foreign = await reactToMessageTool.execute(
      { messageId: 'other-msg', emoji: '👍' },
      ctx
    )
    expect(foreign.isError).toBe(true)
    expect(foreign.content).toMatch(/another session/i)
    expect(other.messages[0].reactions).toBeUndefined()
    expect(task.messages.every((message) => message.reactions === undefined)).toBe(true)
  })

  it('is a quiet, approval-free tool registered in both belts and the core group', () => {
    expect(reactToMessageTool.approval).toBe('never')
    expect(reactToMessageTool.sideEffect).toBe('none')
    expect(messageReactionTools).toContain(reactToMessageTool)
    for (const mode of ['chat', 'cowork'] as const) {
      expect(getBuiltinTools(mode).map((tool) => tool.name)).toContain('react_to_message')
      expect(getBuiltinTools(mode, { tier: 'core' }).map((tool) => tool.name)).toContain(
        'react_to_message'
      )
    }
  })

  it('teaches the model when to react and when not to', () => {
    expect(reactToMessageTool.description).toMatch(/sparingly/i)
    expect(reactToMessageTool.description).toMatch(/never use it to replace a real answer/i)
    expect(reactToMessageTool.description).toMatch(/configured reaction set/i)
  })
})
