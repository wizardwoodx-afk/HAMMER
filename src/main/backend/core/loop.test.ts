/**
 * The turn loop's long-horizon machinery: a transient provider failure must
 * back off and ask again instead of silently ending the run, and a hands-off
 * policy may extend a turn with its own instruction — bounded, so a broken
 * policy can never spin the loop.
 */
import { describe, expect, it } from 'vitest'
import { ImpulseAgent, isTransientProviderMessage } from './loop'
import type { HandsOffTurnPolicy } from './loop'
import type {
  ModelMessage,
  ModelResponse,
  ImpulsePorts,
  ToolSpec,
  ToolResult
} from './types'

function answer(text: string): ModelResponse {
  return { text, toolCalls: [] }
}

function makePorts(responses: Array<ModelResponse | Error>): ImpulsePorts & { calls: ModelMessage[][] } {
  let index = 0
  const calls: ModelMessage[][] = []
  const empty = async (): Promise<never[]> => []
  const ports = {
    calls,
    now: () => 1,
    emit: () => undefined,
    listTools: (): ToolSpec[] => [],
    runTool: async (): Promise<ToolResult> => ({ ok: true, output: '' }),
    memory: {
      list: empty,
      add: async () => {
        throw new Error('unused')
      },
      remove: async () => false,
      search: empty,
      summarize: async () => ''
    },
    skills: {
      list: empty,
      read: async () => null,
      write: async () => {
        throw new Error('unused')
      },
      remove: async () => false,
      setPinned: async () => undefined
    },
    callModel: async (messages: ModelMessage[]) => {
      calls.push([...messages])
      const next = responses[Math.min(index, responses.length - 1)]
      index += 1
      if (next instanceof Error) throw next
      return next
    }
  }
  return ports as unknown as ImpulsePorts & { calls: ModelMessage[][] }
}

const FAST = {
  transientRetries: 2,
  transientRetryBaseMs: 1,
  backgroundReview: false,
  skillNudgeInterval: 0,
  memoryNudgeInterval: 0,
  maxIterations: 20
}

describe('transient provider failures', () => {
  it('backs off and asks the same model again, and the turn survives', async () => {
    const ports = makePorts([
      new Error('HTTP 429 Too Many Requests: rate limit'),
      new Error('fetch failed: connection reset by peer'),
      answer('Recovered and finished.')
    ])
    const emitted: string[] = []
    ports.emit = (event) => {
      emitted.push(event)
    }
    const agent = new ImpulseAgent({ ports, systemPrompt: 'sys', config: FAST })
    const result = await agent.runTurn({ userMessage: 'go' })
    expect(result.finalResponse).toBe('Recovered and finished.')
    expect(ports.calls).toHaveLength(3)
    expect(emitted.filter((event) => event === 'provider:retry')).toHaveLength(2)
  })

  it('gives up honestly once the retries are spent', async () => {
    const ports = makePorts([new Error('429 rate limit')])
    const agent = new ImpulseAgent({ ports, systemPrompt: 'sys', config: FAST })
    const result = await agent.runTurn({ userMessage: 'go' })
    expect(result.stopReason).toBe('error')
    expect(ports.calls).toHaveLength(3) // the first try plus two retries
  })

  it('never retries a hard refusal', async () => {
    const ports = makePorts([new Error('401 invalid api key')])
    const agent = new ImpulseAgent({ ports, systemPrompt: 'sys', config: FAST })
    const result = await agent.runTurn({ userMessage: 'go' })
    expect(result.stopReason).toBe('error')
    expect(ports.calls).toHaveLength(1)
  })

  it('keeps an error as the stop reason when the budget happens to be spent', async () => {
    const ports = makePorts([new Error('401 invalid api key')])
    const agent = new ImpulseAgent({ ports, systemPrompt: 'sys', config: { ...FAST, maxIterations: 1 } })
    const result = await agent.runTurn({ userMessage: 'go' })
    expect(result.stopReason).toBe('error')
  })

  it('never retries a client-side read timeout', async () => {
    // The provider already spent its full deadline. A second attempt in the
    // same turn only makes the person wait through another one.
    const ports = makePorts([
      Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
    ])
    const agent = new ImpulseAgent({ ports, systemPrompt: 'sys', config: FAST })
    const result = await agent.runTurn({ userMessage: 'go' })
    expect(result.stopReason).toBe('error')
    expect(ports.calls).toHaveLength(1)
  })

  it('classifies the shapes of trouble worth another attempt', () => {
    expect(isTransientProviderMessage('503 service temporarily unavailable')).toBe(true)
    expect(isTransientProviderMessage('403 this key may not use that model')).toBe(false)
  })
})

describe('hands-off continuation inside one turn', () => {
  const keepGoing: HandsOffTurnPolicy = {
    shouldContinue: ({ answer }) =>
      answer === 'not done yet'
        ? { continue: true, instruction: 'Keep working: the goal is still open.' }
        : { continue: false }
  }

  it('extends the turn with its own instruction instead of returning control', async () => {
    const ports = makePorts([answer('not done yet'), answer('Now every checkpoint is met.')])
    const emitted: string[] = []
    ports.emit = (event) => {
      emitted.push(event)
    }
    const agent = new ImpulseAgent({ ports, systemPrompt: 'sys', config: FAST, policy: keepGoing })
    const result = await agent.runTurn({ userMessage: 'go' })
    expect(result.finalResponse).toBe('Now every checkpoint is met.')
    expect(result.stopReason).toBe('final')
    expect(ports.calls).toHaveLength(2)
    expect(emitted).toContain('agent:hands_off_continue')
    // The second request ends on the synthetic instruction, never on an
    // assistant row a provider would reject.
    const second = ports.calls[1]
    expect(second[second.length - 1]).toMatchObject({
      role: 'user',
      synthetic: true,
      name: 'hands_off',
      content: 'Keep working: the goal is still open.'
    })
  })

  it('caps the extensions so a broken policy cannot spin the loop', async () => {
    const always: HandsOffTurnPolicy = {
      shouldContinue: () => ({ continue: true, instruction: 'again' })
    }
    const ports = makePorts(Array(20).fill(answer('still thinking')))
    const agent = new ImpulseAgent({
      ports,
      systemPrompt: 'sys',
      config: { ...FAST, maxHandsOffContinuations: 2 },
      policy: always
    })
    const result = await agent.runTurn({ userMessage: 'go' })
    expect(ports.calls).toHaveLength(3) // the answer plus two bounded extensions
    expect(result.finalResponse).toBe('still thinking')
  })

  it('leaves ordinary turns untouched when no policy is installed', async () => {
    const ports = makePorts([answer('plain answer')])
    const agent = new ImpulseAgent({ ports, systemPrompt: 'sys', config: FAST })
    const result = await agent.runTurn({ userMessage: 'go' })
    expect(result.stopReason).toBe('final')
    expect(ports.calls).toHaveLength(1)
  })
})
