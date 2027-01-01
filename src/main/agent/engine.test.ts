/**
 * Compaction in the live turn loop.
 *
 * The unit tests in compaction.test.ts cover the maths. This one drives the
 * real graph with a stub provider and proves the two things that actually
 * decide whether a long task survives: the provider is never handed the whole
 * transcript once it is over budget, and it is handed a summary in place of the
 * turns that were folded away.
 */
import { describe, expect, it } from 'vitest'
import {
  archiveOutboundToolResults,
  effectiveContextBudget,
  runEngineTurn,
  toEngineHistory
} from './engine'
import { computeContextLimits } from './contextBudget'
import { DEFAULT_CONTEXT_TOKEN_BUDGET } from './compaction'
import type { ModelMessage, ToolCall } from '../backend/core/types'
import type { ChatMessage } from '@shared/types'
import type { Provider } from '../backend/provider'

const bulky = (seed: string): string => seed.repeat(60)

function turn(index: number): ModelMessage[] {
  const call: ToolCall = { id: `call_${index}`, name: 'read_file', args: { path: `src/${index}.ts` } }
  return [
    { role: 'user', content: `turn ${index}: ${bulky('inspect the module')} ` },
    { role: 'assistant', content: `reading ${index}`, toolCalls: [call] },
    { role: 'tool', content: `${bulky('file contents here')} ${index}`, toolCallId: call.id },
    { role: 'assistant', content: `done ${index}: ${bulky('summary of findings')} ` }
  ]
}

function history(turns: number): ModelMessage[] {
  const messages: ModelMessage[] = []
  for (let index = 1; index <= turns; index++) messages.push(...turn(index))
  return messages
}

/** Records every wire request so the test can read what the model was given. */
function stubProvider(reply: string): { provider: Provider; sent: string[][] } {
  const sent: string[][] = []
  const provider = {
    settings: { providerId: 'stub', model: 'stub' },
    async *stream(
      messages: { role: string; content: string | null }[]
    ): AsyncGenerator<{ type: 'text'; delta: string } | { type: 'usage'; usage: { prompt: number } }> {
      sent.push(messages.map((message) => `${message.role}:${message.content ?? ''}`))
      // The compaction call gets notes back; every other call ends the turn.
      const isCompaction = messages[0]?.content?.startsWith('You compress part')
      yield { type: 'text', delta: isCompaction ? 'Folded notes: the user wanted the module read.' : reply }
      yield { type: 'usage', usage: { prompt: 900 } }
    }
  }
  return { provider: provider as unknown as Provider, sent }
}

const emptyStore = {
  memories: { all: () => [], insert: () => null, remove: () => false }
} as never

function run(provider: Provider, turns: number, budgetTokens = 1_000): Promise<unknown> {
  return runEngineTurn({
    provider,
    tools: [],
    systemPrompt: 'You are the agent.',
    history: history(turns),
    userMessage: 'Keep going.',
    memoryStore: emptyStore,
    skillsDir: '',
    config: {},
    contextTokenBudget: budgetTokens,
    signal: new AbortController().signal,
    onText: () => undefined,
    onTool: async () => ({ content: 'unused' }),
    emit: () => undefined
  })
}

describe('the failure breaker', () => {
  /** A provider that only ever asks for the same tool. */
  function loopProvider(): { provider: Provider; calls: number } {
    const state = { provider: null as unknown as Provider, calls: 0 }
    state.provider = {
      settings: { providerId: 'stub', model: 'stub' },
      async *stream() {
        state.calls++
        yield {
          type: 'tool_call',
          index: 0,
          id: `call_${state.calls}`,
          name: 'probe',
          args: '{}'
        }
        yield { type: 'usage', usage: { prompt: 10 } }
      }
    } as unknown as Provider
    return state
  }

  const probeTool = {
    name: 'probe',
    title: 'Probe',
    description: 'Always fails.',
    inputSchema: { type: 'object', properties: {} },
    sideEffect: 'read',
    risk: 'low',
    approval: 'never'
  } as never

  it('stops a run that keeps failing the same tool instead of burning the budget', async () => {
    const { provider, calls } = loopProvider()
    const events: string[] = []
    let attempts = 0

    const result = (await runEngineTurn({
      provider,
      tools: [probeTool],
      systemPrompt: 'You are the agent.',
      history: [],
      userMessage: 'Do the thing.',
      memoryStore: emptyStore,
      skillsDir: '',
      config: {},
      contextTokenBudget: 50_000,
      signal: new AbortController().signal,
      onText: () => undefined,
      onTool: async () => {
        attempts++
        return { content: 'boom', isError: true }
      },
      emit: (event) => events.push(event)
    })) as { stopReason: string; apiCallCount: number }

    expect(result.stopReason).toBe('circuit_open')
    expect(events).toContain('agent:circuit_open')
    // Two executed failures trip the harness two-strike impasse; later calls
    // are refused at the gate without executing, and the breaker still stops
    // the run. Executing four times (the old advisory-only behaviour) is gone.
    expect(attempts).toBe(2)
    expect(calls).toBeLessThan(10)
  })

  it('emits exactly one harness:gate trajectory event per tool call', async () => {
    const events: string[] = []
    let calls = 0
    const provider = {
      settings: { providerId: 'stub', model: 'stub' },
      async *stream() {
        calls++
        yield {
          type: 'tool_call',
          index: 0,
          id: `call_${calls}`,
          name: 'probe',
          args: '{}'
        }
        yield { type: 'usage', usage: { prompt: 10 } }
      }
    } as unknown as Provider
    await runEngineTurn({
      provider,
      tools: [probeTool],
      systemPrompt: 'You are the agent.',
      history: [],
      userMessage: 'Do the thing.',
      memoryStore: emptyStore,
      skillsDir: '',
      config: {},
      contextTokenBudget: 50_000,
      signal: new AbortController().signal,
      onText: () => undefined,
      onTool: async () => ({ content: 'boom', isError: true }),
      emit: (event) => events.push(event)
    })
    /* The gate used to emit only for irreversible/second-order calls and
     * then AGAIN for refused ones, so the trajectory both missed ordinary
     * calls and double-counted refused ones. One call, one event. */
    expect(events.filter((event) => event === 'harness:gate')).toHaveLength(calls)
  })

  it('refuses an intent-drifted call at the gate without executing it', async () => {
    const events: string[] = []
    let attempts = 0
    let calls = 0
    const provider = {
      settings: { providerId: 'stub', model: 'stub' },
      async *stream() {
        calls++
        yield {
          type: 'tool_call',
          index: 0,
          id: `call_${calls}`,
          name: 'delete_path',
          args: '{"path":"a.txt"}'
        }
        yield { type: 'usage', usage: { prompt: 10 } }
      }
    } as unknown as Provider
    const deleteTool = {
      name: 'delete_path',
      title: 'Delete',
      description: 'Delete a file.',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
      sideEffect: 'write',
      risk: 'high',
      approval: 'always'
    } as never

    await runEngineTurn({
      provider,
      tools: [deleteTool],
      systemPrompt: 'You are the agent.',
      history: [],
      /* Enterprise (cowork) contract: with no delete in the goal, delete is
       * a forbidden action class — drift must refuse before execution. */
      userMessage: 'Refactor the auth module',
      mode: 'cowork',
      memoryStore: emptyStore,
      skillsDir: '',
      config: {},
      contextTokenBudget: 50_000,
      signal: new AbortController().signal,
      onText: () => undefined,
      onTool: async () => {
        attempts++
        return { content: 'deleted' }
      },
      emit: (event) => events.push(event)
    })

    expect(attempts).toBe(0)
    expect(events.filter((event) => event === 'harness:gate')).toHaveLength(calls)
    expect(calls).toBeGreaterThan(0)
  })
})

describe('turn-loop compaction', () => {
  it('sends the notes and the tail instead of the whole transcript', async () => {
    const { provider, sent } = stubProvider('Carrying on with the plan.')
    await run(provider, 12)

    const compactionCall = sent.find((messages) => messages[0].startsWith('system:You compress part'))
    const mainCall = sent.find((messages) => messages[0] === 'system:You are the agent.')

    expect(compactionCall).toBeDefined()
    expect(mainCall).toBeDefined()
    const main = mainCall as string[]
    // Twelve turns is 48 messages; the model must not see all of them plus the
    // system prompt, the user message and any context row.
    expect(main.length).toBeLessThan(20)
    expect(main.some((message) => message.includes('Earlier in this task, before the part you can see'))).toBe(
      true
    )
    expect(main.some((message) => message.includes('Folded notes: the user wanted the module read.'))).toBe(
      true
    )
    // The newest turn is still verbatim: compaction never eats the present.
    expect(main[main.length - 1]).toContain('Keep going.')
    expect(main[main.length - 2]).toContain('done 12')
  })

  it('sends the whole transcript when it fits', async () => {
    const { provider, sent } = stubProvider('All here.')
    await run(provider, 2, 50_000)

    const main = sent.find((messages) => messages[0] === 'system:You are the agent.') as string[]
    expect(sent.some((messages) => messages[0].startsWith('system:You compress part'))).toBe(false)
    expect(main.filter((message) => message.startsWith('user:turn')).length).toBe(2)
  })
})

/**
 * The answer critic holds a finished answer back once, so a turn that touched
 * the world has to check its own conclusion before the user sees it.
 */
describe('the answer critic', () => {
  function script(replies: Array<{ text?: string; tool?: string }>) {
    const sent: string[][] = []
    let call = 0
    const provider = {
      settings: { providerId: 'stub', model: 'stub' },
      async *stream(messages: { role: string; content: string | null }[]) {
        sent.push(messages.map((message) => `${message.role}:${message.content ?? ''}`))
        const reply = replies[Math.min(call, replies.length - 1)]
        call++
        if (reply?.tool) {
          yield { type: 'tool_call', index: 0, id: `c${call}`, name: reply.tool, args: '{}' }
        } else {
          yield { type: 'text', delta: reply?.text ?? 'The report is written.' }
        }
        yield { type: 'usage', usage: { prompt: 10 } }
      }
    } as unknown as Provider
    return { provider, sent }
  }

  const probeTool = {
    name: 'probe',
    title: 'Probe',
    description: 'Read something.',
    inputSchema: { type: 'object', properties: {} },
    sideEffect: 'read',
    risk: 'low',
    approval: 'never'
  } as never

  function drive(provider: Provider, tools: unknown[]) {
    return runEngineTurn({
      provider,
      tools: tools as never,
      systemPrompt: 'You are the agent.',
      history: [],
      userMessage: 'Write the report.',
      memoryStore: emptyStore,
      skillsDir: '',
      config: {},
      contextTokenBudget: 200_000,
      signal: new AbortController().signal,
      onText: () => undefined,
      onTool: async () => ({ content: 'read ok' }),
      emit: () => undefined
    })
  }

  it('holds a worked answer back once and asks for a self-check', async () => {
    const { provider, sent } = script([{ tool: 'probe' }, { text: 'Done: the report says X.' }])
    await drive(provider, [probeTool])
    const criticRows = sent.flatMap((rows) => rows.filter((row) => row.startsWith('user:Before this answer is delivered')))
    expect(criticRows.length).toBe(1)
    expect(criticRows[0]).toContain('Write the report.')
  })

  it('never fires for a plain answer that touched nothing', async () => {
    const { provider, sent } = script([{ text: 'Paris is the capital of France.' }])
    await drive(provider, [])
    expect(sent.flatMap((rows) => rows.filter((row) => row.includes('Before this answer is delivered')))).toEqual([])
  })

  it('critiques once, not every time it answers', async () => {
    const { provider, sent } = script([{ tool: 'probe' }, { text: 'first draft' }, { text: 'checked answer' }])
    await drive(provider, [probeTool])
    expect(sent.flatMap((rows) => rows.filter((row) => row.startsWith('user:Before this answer is delivered'))).length).toBe(1)
  })
})

describe('context budget adoption', () => {
  it('effectiveContextBudget prefers the explicit budget, derives from a window, else the default', () => {
    expect(
      effectiveContextBudget({ contextTokenBudget: 12_345, contextWindow: 131_072, outputCap: 4_096 })
    ).toBe(12_345)
    expect(effectiveContextBudget({ contextWindow: 131_072, outputCap: 4_096 })).toBe(
      computeContextLimits({ contextWindow: 131_072, outputCap: 4_096 }).compactionThreshold
    )
    expect(effectiveContextBudget({ outputCap: 4_096 })).toBe(DEFAULT_CONTEXT_TOKEN_BUDGET)
  })

  it('archives old large tool results only after preserving them', () => {
    const outbound: ModelMessage[] = [
      { role: 'system', content: 'You are the agent.' },
      ...turn(1),
      ...turn(2),
      ...turn(3)
    ]
    const preserved: ModelMessage[][] = []
    const result = archiveOutboundToolResults(outbound, {
      watermarkTokens: 100,
      archive: (folded) => {
        preserved.push(folded)
        return 'records/task.log'
      }
    })
    expect(result.archived.length).toBeGreaterThan(0)
    expect(result.tokensSaved).toBeGreaterThan(0)
    expect(result.recordPath).toBe('records/task.log')
    // The oldest tool result became a receipt that names the record...
    const receipt = result.messages.find((message) => message.content?.startsWith('[archived tool result'))
    expect(receipt?.content).toContain('records/task.log')
    expect(receipt?.toolCallId).toBe('call_1')
    // ...and the original content went to the record first.
    expect(preserved[0]!.map((message) => message.content ?? '').join('\n')).toContain(
      'file contents here'
    )
  })

  it('never replaces a tool result when no record can be written', () => {
    const outbound: ModelMessage[] = [
      { role: 'system', content: 'You are the agent.' },
      ...turn(1),
      ...turn(2),
      ...turn(3)
    ]
    const result = archiveOutboundToolResults(outbound, {
      watermarkTokens: 100,
      archive: () => undefined
    })
    expect(result.archived).toEqual([])
    expect(result.messages).toBe(outbound)
  })

  it('is a no-op under the watermark', () => {
    const outbound: ModelMessage[] = [
      { role: 'system', content: 'You are the agent.' },
      ...turn(1)
    ]
    const result = archiveOutboundToolResults(outbound, {
      watermarkTokens: 1_000_000,
      archive: () => 'records/task.log'
    })
    expect(result.messages).toBe(outbound)
    expect(result.archived).toEqual([])
  })

  it('runs in the live model call: old tool results are receipted, recent turns are not', async () => {
    const { provider, sent } = stubProvider('Carried on.')
    const huge = 'x'.repeat(120_000) // ~30k tokens each; six of them dominate
    /* One small leading message, then five huge ones, plus the turn's own user
       message: compaction keeps the last six groups, so the folded part stays
       small (compaction declines) while the whole prompt is far over budget -
       exactly the state where archiving is the cheaper rescue. */
    const recent: ModelMessage[] = [{ role: 'user', content: 'recent small one' }]
    for (let index = 0; index < 5; index += 1) {
      recent.push({ role: 'user', content: `recent ${index} ${huge}` })
    }
    const records: string[] = []
    const events: Array<{ event: string; payload: unknown }> = []
    await runEngineTurn({
      provider,
      tools: [],
      systemPrompt: 'You are the agent.',
      history: [...history(8), ...recent],
      userMessage: 'Keep going.',
      memoryStore: emptyStore,
      skillsDir: '',
      config: {},
      contextTokenBudget: 100_000,
      archiveFolded: ({ folded }) => {
        records.push(folded.map((message) => message.content ?? '').join('\n'))
        return 'records/task.log'
      },
      signal: new AbortController().signal,
      onText: () => undefined,
      onTool: async () => ({ content: 'unused' }),
      emit: (event, payload) => events.push({ event, payload })
    })
    const main = sent.find((messages) => messages[0] === 'system:You are the agent.') as string[]
    expect(events.map((entry) => entry.event)).toContain('agent:tool_results_archived')
    expect(main.some((message) => message.startsWith('tool:[archived tool result'))).toBe(true)
    expect(main.some((message) => message.includes('records/task.log'))).toBe(true)
    expect(records.join('\n')).toContain('file contents here')
  })
})

describe('toEngineHistory', () => {
  const row = (over: Partial<ChatMessage>): ChatMessage =>
    ({
      id: 'msg_1',
      role: 'assistant',
      content: 'Here is the report.',
      createdAt: '2026-11-01T00:00:00.000Z',
      ...over
    }) as ChatMessage

  it('carries a reaction to the model, attributed to the user', () => {
    const [out] = toEngineHistory([row({ reactions: ['👍', '🎉'] })])
    const text = out.content ?? ''
    expect(text).toContain('The user reacted to this reply with: 👍 🎉')
    expect(text.startsWith('Here is the report.')).toBe(true)
  })

  it('leaves an unreacted transcript byte-identical', () => {
    const [out] = toEngineHistory([row({})])
    expect(out.content).toBe('Here is the report.')
  })

  it('says "their own message" so a reaction on a user row is not read as the model speaking', () => {
    const [out] = toEngineHistory([row({ role: 'user', reactions: ['👀'] })])
    expect(out.content).toContain('The user reacted to their own message with: 👀')
  })

  it('attributes an agent reaction to the agent, not the user', () => {
    const [out] = toEngineHistory([row({ reactions: ['✅', '👍'], reactionAuthors: { '✅': 'agent' } })])
    const text = out.content ?? ''
    expect(text).toContain('The agent reacted with: ✅')
    expect(text).toContain('The user reacted to this reply with: 👍')
    expect(text).not.toContain('The user reacted to this reply with: ✅')
  })

  it('preserves the error flag on tool messages', () => {
    const [out] = toEngineHistory([
      row({ role: 'tool', toolCallId: 'call_1', name: 'read_file', content: 'failed', error: true })
    ])
    expect(out.role).toBe('tool')
    expect(out.error).toBe(true)
  })
})
