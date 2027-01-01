/**
 * The Home model port over the app's provider.
 *
 * Pinned claims:
 *  1. a provider text reply maps onto each port result (plan, action, summary);
 *  2. streamPlan forwards text and usage chunks and ends with `done`;
 *  3. cancellation and the wall-clock cap surface as typed errors;
 *  4. the air-gap guard refuses a cloud endpoint before any call;
 *  5. the sensitivity gate refuses a blocked payload before any call.
 */
import { describe, expect, it } from 'vitest'
import type {
  ActionInput,
  ModelConfig,
  ModelRequestMeta,
  PlanningInput,
  SummaryInput
} from '@co-think/contracts'
import type { ProviderEvent, StreamOptions, WireMessage } from '../backend/provider'
import type { SensitivityDecider } from '../backend/sensitivityGate'
import {
  SelfImpulseProviderAdapter,
  boundedCallTimeout,
  classifyProviderFailure,
  type ChatStreamer
} from './providerAdapter'

const LOCAL_BASE_URL = 'http://127.0.0.1:11434/v1'
const CLOUD_BASE_URL = 'https://api.example.com/v1'

const CONFIG: ModelConfig = {
  provider: 'openai-compatible',
  model: 'test-model',
  apiKeyRef: null,
  baseUrl: LOCAL_BASE_URL,
  temperature: null,
  maxOutputTokens: 1024,
  timeoutMs: 5_000,
  maxRetries: 0,
  dataPolicy: { sendFileContents: true, redactionLevel: 'standard' }
}

const MANIFEST = {
  runId: 'run-1',
  stepId: null,
  items: [],
  totalTokenEstimate: 0,
  builtAt: '2026-01-01T00:00:00.000Z',
  tokenBudget: 10_000,
  compactedFromSeq: null
}

const PLAN_INPUT: PlanningInput = {
  goal: 'Summarize the workspace',
  manifest: MANIFEST,
  toolCatalog: [],
  budget: { maxToolCalls: 10, maxModelCalls: 5, maxWallTimeSeconds: 60 },
  workspaceScopes: ['/tmp/ws'],
  schemaDescription: 'Produce the plan JSON.'
}

const ACTION_INPUT: ActionInput = {
  goal: 'Summarize the workspace',
  planSnapshotText: 'step survey: list the files',
  stepId: 'survey',
  stepObjective: 'List the files',
  allowedTools: ['fs.list'],
  manifest: MANIFEST,
  toolCatalog: [],
  recentObservations: [],
  instructions: 'Propose the next single action.'
}

const SUMMARY_INPUT: SummaryInput = {
  goal: 'Summarize the workspace',
  items: [{ id: 'item-1', trustClass: 'local-document', text: 'notes' }],
  maxSummaryTokens: 200
}

const PLAN_JSON = JSON.stringify({
  goal: 'Summarize the workspace',
  assumptions: ['The workspace is readable'],
  questionsForUser: [],
  workspaceScopes: ['/tmp/ws'],
  steps: [
    {
      id: 'survey',
      title: 'Survey the workspace',
      objective: 'List the files',
      dependsOn: [],
      optional: false,
      allowedTools: ['fs.list'],
      expectedOutputs: ['A file list'],
      verification: ['At least one entry'],
      risk: 'read'
    }
  ],
  completionCriteria: ['The summary cites the files'],
  limits: { maxToolCalls: 10, maxWallTimeSeconds: 60, maxModelCalls: 5 }
})

const ACTION_JSON = JSON.stringify({
  kind: 'tool_call',
  toolId: 'fs.list',
  args: { path: '/tmp/ws' },
  rationale: 'List the granted folder'
})

interface ChatCall {
  messages: WireMessage[]
  options?: StreamOptions
}

function recordingChat(
  events: (call: ChatCall) => AsyncGenerator<ProviderEvent, void, unknown>
): ChatStreamer & { calls: ChatCall[] } {
  const calls: ChatCall[] = []
  return {
    calls,
    async *stream(messages, options) {
      calls.push({ messages, options })
      yield* events({ messages, options })
    }
  }
}

function textReply(
  text: string,
  usage?: Record<string, number>
): () => AsyncGenerator<ProviderEvent, void, unknown> {
  return async function* () {
    yield { type: 'text', delta: text }
    if (usage) yield { type: 'usage', usage }
    yield { type: 'done' }
  }
}

/** A stream that never answers until the signal aborts, like a hung endpoint. */
function hangingReply(call: ChatCall): AsyncGenerator<ProviderEvent, void, unknown> {
  // eslint-disable-next-line require-yield
  return (async function* (): AsyncGenerator<ProviderEvent, void, unknown> {
    await new Promise<void>((_resolve, reject) => {
      const signal = call.options?.signal
      if (!signal) return
      if (signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'))
        return
      }
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
        once: true
      })
    })
  })()
}

function routerWith(route: 'local' | 'cloud' | 'redacted-cloud' | 'block'): SensitivityDecider {
  const tier = route === 'block' ? 'S3' : 'S0'
  const categories = route === 'block' ? ['credential'] : []
  return {
    decide: () => ({
      route,
      tier,
      categories,
      destination: 'test',
      explanation: 'test decision',
      assessment: { tier, categories, findings: [], reasons: [] }
    })
  }
}

function makeAdapter(
  chat: ChatStreamer,
  overrides: Partial<ConstructorParameters<typeof SelfImpulseProviderAdapter>[0]> = {}
): SelfImpulseProviderAdapter {
  return new SelfImpulseProviderAdapter({
    chat,
    baseUrl: LOCAL_BASE_URL,
    providerKind: 'openai',
    providerId: 'local-test',
    sensitivityRouter: routerWith('cloud'),
    ...overrides
  })
}

function meta(overrides: Partial<ModelRequestMeta> = {}): ModelRequestMeta {
  return {
    runId: 'run-1',
    purpose: 'plan',
    signal: new AbortController().signal,
    maxOutputTokens: 512,
    ...overrides
  }
}

describe('SelfImpulseProviderAdapter', () => {
  it('maps a provider plan reply onto the port result', async () => {
    const chat = recordingChat(textReply(PLAN_JSON, { prompt_tokens: 10, completion_tokens: 5 }))
    const adapter = makeAdapter(chat)
    const result = await adapter.plan(PLAN_INPUT, meta(), CONFIG)
    expect(result.plan.steps.map((step) => step.id)).toEqual(['survey'])
    expect(result.rationaleSummary).toBe('Survey the workspace')
    expect(result.rawText).toBe(PLAN_JSON)
    // The port carries system + user prompts; both reach the provider.
    expect(chat.calls[0]?.messages.map((message) => message.role)).toEqual(['system', 'user'])
  })

  it('maps a provider action reply onto the port result', async () => {
    const adapter = makeAdapter(recordingChat(textReply(ACTION_JSON)))
    const result = await adapter.nextAction(ACTION_INPUT, meta({ purpose: 'next-action' }), CONFIG)
    expect(result.proposal).toMatchObject({ kind: 'tool_call', toolId: 'fs.list' })
    expect(result.rawText).toBe(ACTION_JSON)
  })

  it('refuses an action reply that violates the proposal schema', async () => {
    const adapter = makeAdapter(recordingChat(textReply('not json at all')))
    await expect(
      adapter.nextAction(ACTION_INPUT, meta({ purpose: 'next-action' }), CONFIG)
    ).rejects.toMatchObject({ code: 'provider/schema-violation' })
  })

  it('maps a provider summary reply onto the port result', async () => {
    const adapter = makeAdapter(recordingChat(textReply('A compact summary')))
    const result = await adapter.summarize(SUMMARY_INPUT, meta({ purpose: 'summarize' }), CONFIG)
    expect(result.text).toBe('A compact summary')
    expect(result.preservedSourceIds).toEqual(['item-1'])
    expect(result.tokenEstimate).toBeGreaterThan(0)
  })

  it('streams plan text, usage and a terminal done chunk', async () => {
    const adapter = makeAdapter(
      recordingChat(textReply(PLAN_JSON, { prompt_tokens: 3, completion_tokens: 2 }))
    )
    const chunks = []
    for await (const chunk of adapter.streamPlan(PLAN_INPUT, meta(), CONFIG)) chunks.push(chunk)
    const text = chunks
      .filter((chunk) => chunk.type === 'text')
      .map((chunk) => (chunk as { text: string }).text)
      .join('')
    expect(text).toBe(PLAN_JSON)
    expect(chunks.some((chunk) => chunk.type === 'usage')).toBe(true)
    expect(chunks[chunks.length - 1]).toEqual({ type: 'done' })
    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(false)
  })

  it('types a pre-aborted call as cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    const adapter = makeAdapter(recordingChat(textReply(PLAN_JSON)))
    await expect(adapter.plan(PLAN_INPUT, meta({ signal: controller.signal }), CONFIG)).rejects.toMatchObject({
      code: 'common/cancelled'
    })
  })

  it('types a wall-clock overrun as a timeout', async () => {
    const adapter = makeAdapter(recordingChat(hangingReply), { timeoutMs: 20 })
    await expect(adapter.plan(PLAN_INPUT, meta(), CONFIG)).rejects.toMatchObject({
      code: 'common/timeout'
    })
  })

  it('refuses a cloud endpoint in air-gapped mode before calling the provider', async () => {
    // An uninitialized store reads as air-gapped (the guard fails closed).
    const chat = recordingChat(textReply(PLAN_JSON))
    const adapter = makeAdapter(chat, { baseUrl: CLOUD_BASE_URL })
    await expect(adapter.plan(PLAN_INPUT, meta(), CONFIG)).rejects.toMatchObject({
      code: 'provider/policy-blocked',
      message: expect.stringContaining('Air-Gapped Sovereign Mode')
    })
    expect(chat.calls).toHaveLength(0)
  })

  it('refuses a sensitivity-blocked payload before calling the provider', async () => {
    const chat = recordingChat(textReply(PLAN_JSON))
    const adapter = makeAdapter(chat, { sensitivityRouter: routerWith('block') })
    await expect(adapter.plan(PLAN_INPUT, meta(), CONFIG)).rejects.toMatchObject({
      code: 'provider/policy-blocked',
      message: expect.stringContaining('Sensitivity routing blocked')
    })
    expect(chat.calls).toHaveLength(0)
  })

  it('reports unknown cost instead of inventing one', () => {
    const adapter = makeAdapter(recordingChat(textReply(PLAN_JSON)))
    expect(adapter.estimateCostMicros('any-model', 100, 100)).toBeNull()
  })
})

describe('boundedCallTimeout', () => {
  it('defaults, floors and caps the wall clock', () => {
    expect(boundedCallTimeout()).toBe(120_000)
    expect(boundedCallTimeout(0)).toBe(120_000)
    expect(boundedCallTimeout(1_000)).toBe(1_000)
    expect(boundedCallTimeout(10_000_000)).toBe(300_000)
    expect(boundedCallTimeout(5_000, 100)).toBe(100)
  })
})

describe('classifyProviderFailure', () => {
  it('separates auth, capacity, timeout and abort failures', () => {
    expect(classifyProviderFailure('provider 401: invalid key')).toBe('provider/auth-failed')
    expect(classifyProviderFailure('provider 429: rate limit')).toBe('provider/overloaded')
    expect(classifyProviderFailure('request timed out')).toBe('common/timeout')
    expect(classifyProviderFailure('The operation was aborted')).toBe('common/cancelled')
    expect(classifyProviderFailure('socket hang up')).toBe('provider/request-failed')
  })
})
