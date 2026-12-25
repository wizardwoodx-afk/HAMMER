/**
 * Session titles: the deterministic fallback over many raw message shapes,
 * the model path (success, failure, timeout, abort), and the application rules
 * that keep a person's rename and make the hook once-only.
 */
import { describe, expect, it, vi } from 'vitest'
import type { ChatMessage, Task } from '@shared/types'
import {
  autoTitleTask,
  cleanModelTitle,
  deriveTitle,
  fallbackTitle,
  isPlaceholderTitle,
  titleEligibility,
  type TitleExchange
} from './titleService'

const exchange: TitleExchange = {
  userMessage: 'I NEED U TO FIND WHAT IS TODAYS DATE.??..',
  assistantReply: 'Today is Saturday, December 19, 2026.'
}

function message(role: ChatMessage['role'], content: string, id: string): ChatMessage {
  return { id, role, content, createdAt: '2026-12-19T00:00:00.000Z' }
}

function taskFixture(overrides: Partial<Task> = {}): Task {
  const first = 'I NEED U TO FIND WHAT IS TODAYS DATE.??..'
  return {
    id: 't1',
    title: first,
    objective: first,
    status: 'running',
    mode: 'chat',
    permissionMode: 'auto',
    folders: [],
    messages: [
      message('user', first, 'm1'),
      message('assistant', 'Today is Saturday.', 'm2')
    ],
    steps: [],
    plan: [],
    artifacts: [],
    createdAt: '2026-12-19T00:00:00.000Z',
    updatedAt: '2026-12-19T00:00:00.000Z',
    ...overrides
  } as Task
}

describe('fallbackTitle', () => {
  const table: Array<[string, string]> = [
    // Raw first sentences from the real app, in the shapes people actually type.
    ['I NEED U TO FIND WHAT IS TODAYS DATE.??..', 'Find todays date'],
    ['can you please fix the login bug in src/main/auth.ts', 'Fix the login bug'],
    ["hey, what's the weather in Paris?", 'Weather in Paris'],
    ['Please summarize this PDF: https://example.com/doc.pdf', 'Summarize this PDF'],
    ['how do I add a new provider?', 'Add a new provider'],
    ['Fix the bug', 'Fix the bug'],
    ['explain this code `foo()`', 'Explain this code'],
    ["what's 2+2?", '2+2'],
    ['Hi', 'New chat'],
    ['ok', 'New chat'],
    ['   \n  ', 'New chat'],
    ['https://example.com/only-a-link', 'New chat'],
    ['I want you to refactor the authentication module and update every caller', 'Refactor the authentication module and update…'],
    ['open C:\\Users\\me\\project\\main.ts and tell me what it does', 'Open and tell me what it does']
  ]
  for (const [input, expected] of table) {
    it(`turns ${JSON.stringify(input)} into ${JSON.stringify(expected)}`, () => {
      expect(fallbackTitle(input)).toBe(expected)
    })
  }

  it('never ends in the middle of a word', () => {
    const title = fallbackTitle(
      'Investigate why the websocket reconnect loop spins forever after the network drops'
    )
    expect(title.length).toBeLessThanOrEqual(49)
    expect(title.endsWith('…')).toBe(true)
    expect(title.slice(0, -1).endsWith(' ')).toBe(false)
    const lastWord = title.slice(0, -1).split(' ').at(-1) ?? ''
    expect('Investigate why the websocket reconnect loop spins forever'.split(' ')).toContain(lastWord)
  })

  it('folds shouting to sentence case but keeps mixed-case names', () => {
    expect(fallbackTitle('FIX THE LOGIN BUG')).toBe('Fix the login bug')
    expect(fallbackTitle('fix the GitHub login')).toBe('Fix the GitHub login')
  })
})

describe('cleanModelTitle', () => {
  it('takes one line, unwraps quotes and drops the end mark', () => {
    expect(cleanModelTitle('  "Login Bug Fix".  \n(second line)')).toBe('Login Bug Fix')
    expect(cleanModelTitle('Title: Fix the date lookup!')).toBe('Fix the date lookup')
    expect(cleanModelTitle('')).toBe('')
  })
})

describe('deriveTitle', () => {
  it('uses the model title when the call answers', async () => {
    await expect(deriveTitle(exchange, { complete: async () => '  "Date Lookup". ' })).resolves.toBe(
      'Date Lookup'
    )
  })

  it('falls back when no provider is available', async () => {
    await expect(deriveTitle(exchange)).resolves.toBe(fallbackTitle(exchange.userMessage))
  })

  it('falls back when the call fails', async () => {
    const title = await deriveTitle(exchange, {
      complete: async () => {
        throw new Error('offline')
      }
    })
    expect(title).toBe(fallbackTitle(exchange.userMessage))
  })

  it('falls back when the call hangs past the timeout', async () => {
    const title = await deriveTitle(exchange, {
      complete: () => new Promise<string>(() => undefined),
      timeoutMs: 20
    })
    expect(title).toBe(fallbackTitle(exchange.userMessage))
  })

  it('falls back when the run aborts the call', async () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 5)
    const title = await deriveTitle(exchange, {
      complete: () => new Promise<string>(() => undefined),
      signal: controller.signal,
      timeoutMs: 2_000
    })
    expect(title).toBe(fallbackTitle(exchange.userMessage))
  })

  it('falls back when the model answers nothing title-shaped', async () => {
    await expect(deriveTitle(exchange, { complete: async () => '   ' })).resolves.toBe(
      fallbackTitle(exchange.userMessage)
    )
  })
})

describe('isPlaceholderTitle', () => {
  it('recognizes both raw derivations and the neutral placeholders', () => {
    expect(isPlaceholderTitle('New chat', 'anything')).toBe(true)
    expect(isPlaceholderTitle('Fix the bug', 'Fix the bug\nmore')).toBe(true)
    const long = 'A first sentence that is long enough to pass the fifty-two character cut'
    expect(isPlaceholderTitle(`${long.slice(0, 52).trimEnd()}…`, long)).toBe(true)
    expect(isPlaceholderTitle('My own name', long)).toBe(false)
  })
})

describe('titleEligibility', () => {
  it('is eligible for the first exchange under the raw title', () => {
    expect(titleEligibility(taskFixture())).toBe('eligible')
  })

  it('never touches a task the person titled', () => {
    expect(titleEligibility(taskFixture({ titleSource: 'user' }))).toBe('user-titled')
  })

  it('treats a title that is no longer the raw derivation as a rename', () => {
    expect(titleEligibility(taskFixture({ title: 'My own name' }))).toBe('renamed')
  })

  it('waits for exactly one assistant reply (once-only)', () => {
    expect(
      titleEligibility(taskFixture({ messages: [message('user', 'hello', 'm1')] }))
    ).toBe('no-first-exchange')
    expect(
      titleEligibility(
        taskFixture({
          messages: [
            message('user', 'hello', 'm1'),
            message('assistant', 'one', 'm2'),
            message('assistant', 'two', 'm3')
          ]
        })
      )
    ).toBe('no-first-exchange')
  })
})

describe('autoTitleTask', () => {
  function deps(task: Task, complete?: (prompt: string, signal: AbortSignal) => Promise<string>) {
    return {
      task,
      complete,
      save: vi.fn(async () => undefined),
      publish: vi.fn()
    }
  }

  it('applies the model title and marks the source auto', async () => {
    const task = taskFixture()
    const input = deps(task, async () => 'Date Lookup')
    await expect(autoTitleTask(input)).resolves.toBe('Date Lookup')
    expect(task.title).toBe('Date Lookup')
    expect(task.titleSource).toBe('auto')
    expect(input.save).toHaveBeenCalledTimes(1)
    expect(input.publish).toHaveBeenCalledTimes(1)
  })

  it('applies the local fallback when the model fails', async () => {
    const task = taskFixture()
    const input = deps(task, async () => {
      throw new Error('offline')
    })
    await expect(autoTitleTask(input)).resolves.toBe('Find todays date')
    expect(task.title).toBe('Find todays date')
  })

  it('never runs for a user-titled task', async () => {
    const task = taskFixture({ titleSource: 'user', title: 'My own name' })
    const complete = vi.fn(async () => 'Date Lookup')
    const input = deps(task, complete)
    await expect(autoTitleTask(input)).resolves.toBeUndefined()
    expect(complete).not.toHaveBeenCalled()
    expect(task.title).toBe('My own name')
    expect(input.save).not.toHaveBeenCalled()
  })

  it('never clobbers a rename that landed while the model was answering', async () => {
    const task = taskFixture()
    const input = deps(task, async () => {
      task.title = 'Renamed meanwhile'
      return 'Date Lookup'
    })
    await expect(autoTitleTask(input)).resolves.toBeUndefined()
    expect(task.title).toBe('Renamed meanwhile')
    expect(input.save).not.toHaveBeenCalled()
  })

  it('runs once: a second call finds nothing to do', async () => {
    const task = taskFixture()
    const input = deps(task, async () => 'Date Lookup')
    await autoTitleTask(input)
    await expect(autoTitleTask(input)).resolves.toBeUndefined()
    expect(input.save).toHaveBeenCalledTimes(1)
  })
})
