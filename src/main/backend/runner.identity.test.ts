import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The backend runner's coworker identity: a run speaks as the teammate the
 * surface selected, resolved from the teammate registry - and never loses the
 * original default when no teammate is selected or the registry is down.
 */

const h = vi.hoisted(() => ({
  get: vi.fn(),
  primary: vi.fn()
}))

vi.mock('../services/agentSystems', () => ({
  teammateService: { get: h.get, primary: h.primary }
}))

import { AgentRunner, type RunnerSettings } from './runner'
import type { BackendStore } from './store'
import type { Provider } from './provider'

const SYSTEM_PROMPT =
  'You are Vesta, the Coworker the user talks to inside the SelfImpulse application.'

function makeRunner(findById: (id: string) => unknown = () => null): AgentRunner {
  const settings = {
    systemPrompt: SYSTEM_PROMPT,
    permissions: {},
    sandbox: true,
    memoryEnabled: false,
    maxIterations: 4,
    maxOutputTokens: 1024,
    temperature: 0,
    tier: 'auto',
    tierConfig: {}
  } as unknown as RunnerSettings
  return new AgentRunner({
    provider: {} as unknown as Provider,
    store: { agents: { findById } } as unknown as BackendStore,
    emit: () => undefined,
    settings,
    workspace: 'C:/ws'
  })
}

const NEW_LANDS = {
  id: 'mate_newlands',
  name: 'NEW LANDS',
  instructions: 'You are NEW LANDS, the owner of land operations.'
}

beforeEach(() => {
  h.get.mockReset()
  h.primary.mockReset()
})

describe('backend runner coworker identity', () => {
  it('answers as the teammate a specific id names', async () => {
    h.get.mockResolvedValue(NEW_LANDS)
    const agent = await makeRunner().resolveRunAgent('mate_newlands')
    expect(agent).toMatchObject({
      id: 'mate_newlands',
      name: 'NEW LANDS',
      prompt: NEW_LANDS.instructions
    })
  })

  it('answers as the primary teammate for default ids - the coworker the session displays', async () => {
    h.primary.mockResolvedValue(NEW_LANDS)
    for (const id of [undefined, 'agent-local', 'selfimpulse', 'knight', 'impulse']) {
      const agent = await makeRunner().resolveRunAgent(id)
      expect(agent, String(id)).toMatchObject({ id: 'mate_newlands', name: 'NEW LANDS' })
    }
    expect(h.primary).toHaveBeenCalledTimes(5)
  })

  it('keeps the original defaults when no teammate is selected', async () => {
    h.get.mockResolvedValue(null)
    h.primary.mockResolvedValue(null)
    const runner = makeRunner()
    expect(await runner.resolveRunAgent('selfimpulse')).toMatchObject({
      id: 'selfimpulse',
      name: 'SelfImpulse',
      prompt: SYSTEM_PROMPT
    })
    expect(await runner.resolveRunAgent('nobody')).toMatchObject({
      id: 'selfimpulse',
      name: 'SelfImpulse'
    })
  })

  it('keeps a backend-registered agent ahead of the generic default', async () => {
    h.get.mockResolvedValue(null)
    h.primary.mockResolvedValue(null)
    const findById = vi.fn(() => ({
      id: 'main',
      name: 'Main',
      prompt: 'backend agent prompt',
      tools: []
    }))
    const agent = await makeRunner(findById).resolveRunAgent('main')
    expect(agent).toMatchObject({ id: 'main', name: 'Main', prompt: 'backend agent prompt' })
  })

  it('fails open to the original identity when the registry is unavailable', async () => {
    h.get.mockRejectedValue(new Error('registry offline'))
    h.primary.mockRejectedValue(new Error('registry offline'))
    const runner = makeRunner()
    expect(await runner.resolveRunAgent('mate_newlands')).toMatchObject({
      id: 'selfimpulse',
      name: 'SelfImpulse'
    })
    expect(await runner.resolveRunAgent('selfimpulse')).toMatchObject({
      id: 'selfimpulse',
      name: 'SelfImpulse'
    })
  })
})
