/**
 * Ready-made agents marketplace: catalog integrity, installed-state behaviour
 * and the idempotent install onto the workforce machinery (through an injected
 * hiring port - the real port is the teammate registry singleton).
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentMarketplace,
  AgentMarketplaceStateFile,
  MarketplaceAgentError,
  engineForMarketplaceAgent,
  instructionsForMarketplaceAgent,
  parseAgentMarketplaceState,
  parseMarketplaceCatalog,
  type MarketplaceAgentCatalogEntry,
  type MarketplaceAgentHireInput,
  type MarketplaceAgentHirePort
} from './agentMarketplace'

/* ── Catalog integrity over the shipped document ────────────────────────── */

const shippedCatalogPath = join(process.cwd(), 'resources', 'marketplace', 'agents', 'catalog.json')

function readShippedCatalog(): unknown {
  return JSON.parse(readFileSync(shippedCatalogPath, 'utf8'))
}

describe('the shipped marketplace catalog', () => {
  it('parses into 67 unique ready-made agents', () => {
    const agents = parseMarketplaceCatalog(readShippedCatalog())
    expect(agents).toHaveLength(67)
    expect(new Set(agents.map((agent) => agent.id)).size).toBe(67)
    expect(agents.map((agent) => agent.id)).toEqual(
      expect.arrayContaining(['ceo', 'privacy-officer', 'principal-engineer'])
    )
  })

  it('carries every required field, with no empty section', () => {
    const agents = parseMarketplaceCatalog(readShippedCatalog())
    for (const agent of agents) {
      expect(agent.id, 'id').toMatch(/^[a-z0-9][a-z0-9-]*$/)
      expect(agent.personaName.length, `${agent.id} persona`).toBeGreaterThan(0)
      expect(agent.title.length, `${agent.id} title`).toBeGreaterThan(0)
      expect(agent.department.length, `${agent.id} department`).toBeGreaterThan(0)
      expect(agent.seniority.length, `${agent.id} seniority`).toBeGreaterThan(0)
      expect(agent.description.length, `${agent.id} description`).toBeGreaterThan(0)
      // Tags are the department plus the seniority, exactly as the generator promises.
      expect(agent.tags, `${agent.id} tags`).toEqual(
        expect.arrayContaining([agent.department, agent.seniority])
      )
      for (const [name, value] of Object.entries(agent.counts)) {
        expect(value, `${agent.id} counts.${name}`).toBeGreaterThan(0)
      }
      for (const [name, value] of Object.entries(agent.install)) {
        if (Array.isArray(value)) {
          expect(value.length, `${agent.id} install.${name}`).toBeGreaterThan(0)
          expect(
            value.every((entry) => typeof entry === 'string' && entry.trim().length > 0),
            `${agent.id} install.${name} entries`
          ).toBe(true)
        } else {
          expect(value.trim().length, `${agent.id} install.${name}`).toBeGreaterThan(0)
        }
      }
    }
  })

  it('covers every department of the source roster', () => {
    const agents = parseMarketplaceCatalog(readShippedCatalog())
    expect(new Set(agents.map((agent) => agent.department))).toEqual(
      new Set([
        'executive',
        'operations',
        'finance',
        'technology',
        'product',
        'marketing',
        'revenue',
        'people',
        'security',
        'data',
        'ai',
        'legal',
        'compliance',
        'design',
        'customers'
      ])
    )
  })

  it('refuses a malformed document instead of installing half a catalog', () => {
    expect(() => parseMarketplaceCatalog({ version: 2, agents: [] })).toThrow(/version 2/)
    expect(() => parseMarketplaceCatalog({ version: 1, agents: [] })).toThrow(/non-empty list/)
    const entry = (parseMarketplaceCatalog(readShippedCatalog()) as MarketplaceAgentCatalogEntry[])[0]!
    expect(() => parseMarketplaceCatalog({ version: 1, agents: [entry, entry] })).toThrow(
      /duplicate agent id/
    )
    const { install: _install, ...withoutInstall } = entry
    expect(() => parseMarketplaceCatalog({ version: 1, agents: [withoutInstall] })).toThrow(
      /install is not an object/
    )
  })
})

/* ── Service behaviour on a small fixture catalog ──────────────────────── */

function fixtureCatalog(): MarketplaceAgentCatalogEntry[] {
  const base = {
    department: 'executive',
    seniority: 'chief',
    tags: ['executive', 'chief'],
    counts: { playbooks: 2, kpis: 2, decisionPolicies: 1, escalationRules: 1, memorySeeds: 1 },
    install: {
      charterSummary: 'Keep the work honest and the numbers checkable.',
      playbookTitles: ['Write the plan', 'Review the plan'],
      kpiNames: ['Plan accuracy'],
      decisionPolicySummaries: ['planning: Ship only a reviewed plan. Default verdict: reject.'],
      escalationTriggers: ['critical -> founder: The plan is unsafe'],
      rubricHighlights: ['Every claim is evidenced'],
      onboardingMilestones: ['day-1: Read the charter']
    }
  }
  return [
    { id: 'test-strategist', personaName: 'Ada Probe', title: 'Test Strategist', description: 'Sets the test strategy.', ...base },
    {
      id: 'test-analyst',
      personaName: 'Boris Ledger',
      title: 'Test Analyst',
      description: 'Checks the numbers.',
      ...base,
      department: 'data',
      seniority: 'specialist',
      tags: ['data', 'specialist']
    }
  ]
}

interface HiringFixture {
  port: MarketplaceAgentHirePort
  hired: MarketplaceAgentHireInput[]
  live: Set<string>
  hire: ReturnType<typeof vi.fn>
}

function makeHiring(): HiringFixture {
  const hired: MarketplaceAgentHireInput[] = []
  const live = new Set<string>()
  let counter = 0
  const hire = vi.fn(async (input: MarketplaceAgentHireInput) => {
    hired.push(input)
    counter += 1
    const agentId = `agent_${counter}`
    live.add(agentId)
    return { agentId }
  })
  return {
    port: { hire, isHired: async (agentId) => live.has(agentId) },
    hired,
    live,
    hire
  }
}

describe('AgentMarketplace', () => {
  let dir: string
  let statePath: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agent-marketplace-'))
    statePath = join(dir, 'marketplace', 'agents-installed.json')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function makeMarketplace(hiring = makeHiring()): { marketplace: AgentMarketplace; hiring: HiringFixture } {
    return {
      marketplace: new AgentMarketplace({
        stateFile: new AgentMarketplaceStateFile(statePath),
        catalog: fixtureCatalog(),
        hiring: hiring.port
      }),
      hiring
    }
  }

  it('lists the catalog with installed flags from the state store', async () => {
    const { marketplace } = makeMarketplace()
    const fresh = await marketplace.list()
    expect(fresh.map((agent) => agent.id)).toEqual(['test-strategist', 'test-analyst'])
    expect(fresh.every((agent) => !agent.installed)).toBe(true)
    expect(fresh[0]).toMatchObject({
      name: 'Ada Probe',
      title: 'Test Strategist',
      department: 'executive',
      playbooks: 2,
      kpis: 2
    })

    await marketplace.install('test-strategist')
    const after = await marketplace.list()
    expect(after.find((agent) => agent.id === 'test-strategist')?.installed).toBe(true)
    expect(after.find((agent) => agent.id === 'test-analyst')?.installed).toBe(false)
  })

  it('installs once and is idempotent on the second call', async () => {
    const { marketplace, hiring } = makeMarketplace()
    const first = await marketplace.install('test-strategist')
    expect(first).toEqual({ agentId: 'agent_1', alreadyInstalled: false, engineId: 'work' })
    expect(hiring.hire).toHaveBeenCalledTimes(1)
    const hireInput = hiring.hired[0]!
    expect(hireInput).toMatchObject({
      catalogId: 'test-strategist',
      name: 'Ada Probe',
      job: 'Test Strategist',
      engineId: 'work'
    })
    expect(hireInput.instructions).toContain('You are Ada Probe, the Test Strategist')
    expect(hireInput.instructions).toContain('Keep the work honest')
    expect(hireInput.instructions).toContain('- Write the plan')
    expect(hireInput.instructions).toContain('## Escalate on these triggers')

    const second = await marketplace.install('test-strategist')
    expect(second).toEqual({ agentId: 'agent_1', alreadyInstalled: true, engineId: 'work' })
    expect(hiring.hire).toHaveBeenCalledTimes(1)
  })

  it('remembers installs across instances (a restart does not re-hire)', async () => {
    const first = makeMarketplace()
    await first.marketplace.install('test-strategist')

    // A restart keeps the registry (the hired teammate still exists) but
    // builds a fresh marketplace instance over the same state file.
    const second = makeMarketplace()
    second.hiring.live.add('agent_1')
    const again = await second.marketplace.install('test-strategist')
    expect(again).toEqual({ agentId: 'agent_1', alreadyInstalled: true, engineId: 'work' })
    expect(second.hiring.hire).not.toHaveBeenCalled()
  })

  it('reinstalls when the recorded teammate is gone', async () => {
    const { marketplace, hiring } = makeMarketplace()
    const first = await marketplace.install('test-strategist')
    hiring.live.delete(first.agentId)

    const again = await marketplace.install('test-strategist')
    expect(again.agentId).toBe('agent_2')
    expect(again.alreadyInstalled).toBe(false)
    expect(hiring.hire).toHaveBeenCalledTimes(2)

    const state = parseAgentMarketplaceState(
      JSON.parse(readFileSync(statePath, 'utf8'))
    )
    expect(state.installed['test-strategist']?.agentId).toBe('agent_2')
  })

  it('serializes concurrent installs of the same id into one hire', async () => {
    const { marketplace, hiring } = makeMarketplace()
    const [a, b] = await Promise.all([
      marketplace.install('test-strategist'),
      marketplace.install('test-strategist')
    ])
    expect(hiring.hire).toHaveBeenCalledTimes(1)
    expect(a.agentId).toBe(b.agentId)
  })

  it('refuses an unknown id with the typed error', async () => {
    const { marketplace, hiring } = makeMarketplace()
    await expect(marketplace.install('no-such-agent')).rejects.toMatchObject({
      name: 'MarketplaceAgentError',
      code: 'UNKNOWN_AGENT'
    })
    expect(hiring.hire).not.toHaveBeenCalled()
  })

  it('reports a failed hire as the typed INSTALL_FAILED and records nothing', async () => {
    const hiring = makeHiring()
    hiring.hire.mockRejectedValueOnce(new Error('registry offline'))
    const { marketplace } = makeMarketplace(hiring)
    await expect(marketplace.install('test-strategist')).rejects.toMatchObject({
      code: 'INSTALL_FAILED'
    })
    const state = await new AgentMarketplaceStateFile(statePath).read()
    expect(state.installed).toEqual({})
  })

  it('quarantines a corrupt state file instead of resetting it silently', async () => {
    mkdirSync(join(dir, 'marketplace'), { recursive: true })
    writeFileSync(statePath, '{ not json', 'utf8')
    const { marketplace } = makeMarketplace()

    await expect(marketplace.list()).resolves.toHaveLength(2)
    const siblings = readdirSync(join(dir, 'marketplace'))
    const quarantined = siblings.filter((name) => name.startsWith('agents-installed.json.corrupt-'))
    expect(quarantined).toHaveLength(1)
    expect(readFileSync(join(dir, 'marketplace', quarantined[0]!), 'utf8')).toBe('{ not json')

    // A fresh store was written only after the next deliberate install.
    await marketplace.install('test-strategist')
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toMatchObject({ version: 1 })
  })

  it('quarantines a structurally wrong state document too', async () => {
    mkdirSync(join(dir, 'marketplace'), { recursive: true })
    writeFileSync(
      statePath,
      JSON.stringify({ version: 9, installed: { ceo: { agentId: 'x', installedAt: 'not-a-date' } } }),
      'utf8'
    )
    const { marketplace } = makeMarketplace()
    await expect(marketplace.list()).resolves.toHaveLength(2)
    expect(
      readdirSync(join(dir, 'marketplace')).some((name) =>
        name.startsWith('agents-installed.json.corrupt-')
      )
    ).toBe(true)
  })

  it('hires organizational roles on the Work engine', async () => {
    expect(engineForMarketplaceAgent()).toBe('work')
    const agents = parseMarketplaceCatalog(readShippedCatalog())
    for (const agent of agents) {
      expect(instructionsForMarketplaceAgent(agent)).toContain(agent.personaName)
    }
  })

  it('exposes a typed error class for the IPC layer', () => {
    const error = new MarketplaceAgentError('UNKNOWN_AGENT', 'nope')
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('MarketplaceAgentError')
    expect(error.code).toBe('UNKNOWN_AGENT')
  })
})
