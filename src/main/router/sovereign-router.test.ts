/**
 * SelfImpulse — the HybridRouter facade tests: the full pipeline (policy →
 * breaker veto → prefix lookup → cost adjustment), receipt feedback via
 * onInferenceComplete, runtime policy changes and the status view.
 */

import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_COMPLEXITY_WEIGHTS,
  DEFAULT_COST_ASSUMPTIONS,
  HybridRouter,
  PREFIX_CACHE_HIT_COST_FRACTION,
  PrefixCache,
  SpendBreakers,
  cachedAdjustedCostMicros,
  createRouterServices,
  staticCatalog
} from './index'
import type { RouterModelOffering, RouterPolicy } from './index'
import { createBreakersFile, DEFAULT_BREAKER_CAPS } from './index'
import { isSelfImpulseError } from '@shared/sovereign'
import type { SelfImpulseError } from '@shared/sovereign'

/** Fresh tmp dir for a test. */
async function makeTmpDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'si-router-'))
}

/** Assert a promise rejects with a SelfImpulseError of the given code. */
async function expectReject(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise
  } catch (e) {
    expect(isSelfImpulseError(e)).toBe(true)
    expect((e as SelfImpulseError).code).toBe(code)
    return
  }
  throw new Error(`expected the call to reject with ${code}, but it resolved`)
}

/** Assert a sync call throws a SelfImpulseError with the given code. */
function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown = null
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, 'expected the call to throw').not.toBeNull()
  expect(isSelfImpulseError(caught)).toBe(true)
  expect((caught as SelfImpulseError).code).toBe(code)
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const LOCAL: RouterModelOffering = {
  provider: 'local',
  model: 'phi-4-mini',
  lane: 'local',
  inputCostMicrosPerMTok: 0,
  outputCostMicrosPerMTok: 0,
  maxOutputTokens: 4_096
}

const CHEAP_CLOUD: RouterModelOffering = {
  provider: 'openai',
  model: 'gpt-4.1-mini',
  lane: 'cloud',
  inputCostMicrosPerMTok: 400_000,
  outputCostMicrosPerMTok: 1_600_000,
  maxOutputTokens: 16_384
}

const PREMIUM_CLOUD: RouterModelOffering = {
  provider: 'anthropic',
  model: 'claude-sonnet-4-5',
  lane: 'cloud',
  inputCostMicrosPerMTok: 3_000_000,
  outputCostMicrosPerMTok: 15_000_000,
  maxOutputTokens: 64_000
}

const CATALOG = staticCatalog([LOCAL, CHEAP_CLOUD, PREMIUM_CLOUD])

/** The default test policy: cloud on, public pinned to the cheap model. */
function policy(overrides: Partial<RouterPolicy> = {}): RouterPolicy {
  return {
    cloudEnabled: true,
    confidentialCloudOptIn: false,
    complexityCloudThreshold: 0.55,
    premiumThreshold: 0.95,
    cloudHeadroomFloorMicros: 0,
    pins: { public: { provider: 'openai', model: 'gpt-4.1-mini' } },
    weights: DEFAULT_COMPLEXITY_WEIGHTS,
    cost: DEFAULT_COST_ASSUMPTIONS,
    ...overrides
  }
}

/** The epoch the suite's clock starts at. */
const T0 = Date.UTC(2026, 1, 12, 10, 30)
function testClock(): { now: () => number; advance: (ms: number) => void } {
  let current = T0
  return { now: () => current, advance: (ms: number) => (current += ms) }
}

/** A wired router over a tmp store. */
async function makeRouter(
  opts: {
    caps?: { workflowMicros: number; agentMicros: number; dailyMicros: number }
    policy?: RouterPolicy
  } = {}
): Promise<{
  router: HybridRouter
  breakers: SpendBreakers
  prefix: PrefixCache
  clock: { now: () => number; advance: (ms: number) => void }
  dir: string
}> {
  const dir = await makeTmpDir()
  const clock = testClock()
  const caps = opts.caps ?? { workflowMicros: 10_000_000, agentMicros: 10_000_000, dailyMicros: 10_000_000 }
  const breakers = new SpendBreakers({
    state: createBreakersFile(join(dir, 'breakers.json')),
    caps,
    clock: clock.now
  })
  await breakers.ready()
  const prefix = new PrefixCache({ clock: clock.now })
  const router = new HybridRouter({
    catalog: CATALOG,
    policy: opts.policy ?? policy(),
    breakers,
    prefix,
    clock: clock.now
  })
  return { router, breakers, prefix, clock, dir }
}

/** A complex prompt pinned to the cloud lane by the pin. */
const PROMPT = `Analyze the deployment failure, evaluate the blast radius, and plan
the rollback sequence. Compare the two candidate mitigations and derive
the root cause from the release notes. Investigate the API surface change
and diagnose the regression. | stage | status |
| build | ok |
{"incident": "ingress"}`

// ---------------------------------------------------------------------------
// cachedAdjustedCostMicros (the 10% cached-token assumption)
// ---------------------------------------------------------------------------

describe('cachedAdjustedCostMicros', () => {
  it('hand-computes fresh tokens at list and cached tokens at 10%', () => {
    // 150 input, 100 cached at 0.4M/MTok: (50 + 100*0.1) * 0.4 = 24.
    // Output 512 at 1.6M/MTok: 819.2 → total 843.2 → 843.
    expect(cachedAdjustedCostMicros(CHEAP_CLOUD, 150, 100, 512)).toBe(843)
    expect(PREFIX_CACHE_HIT_COST_FRACTION).toBe(0.1)
    // All tokens cached: (0 + 100×0.1) × 0.4 = 4 + 819.2 → 823.
    expect(cachedAdjustedCostMicros(CHEAP_CLOUD, 100, 100, 512)).toBe(823)
    // Zero cached is the plain estimate.
    expect(cachedAdjustedCostMicros(CHEAP_CLOUD, 150, 0, 512)).toBe(60 + 819)
    // Local pricing stays 0.
    expect(cachedAdjustedCostMicros(LOCAL, 150, 100, 512)).toBe(0)
    // Output clamped by the ceiling.
    expect(cachedAdjustedCostMicros({ ...CHEAP_CLOUD, maxOutputTokens: 100 }, 0, 0, 512)).toBe(
      Math.round((100 * 1_600_000) / 1_000_000)
    )
  })

  it('validates the cached-token bound', () => {
    expectCode(() => cachedAdjustedCostMicros(CHEAP_CLOUD, 10, 11, 1), 'INVALID_INPUT')
    expectCode(() => cachedAdjustedCostMicros(CHEAP_CLOUD, 10, -1, 1), 'INVALID_INPUT')
    expectCode(() => cachedAdjustedCostMicros(CHEAP_CLOUD, 10, 1.5, 1), 'INVALID_INPUT')
  })
})

// ---------------------------------------------------------------------------
// The facade pipeline
// ---------------------------------------------------------------------------

describe('HybridRouter — the decision pipeline', () => {
  it('a public, complex request routes to the pinned cloud model', async () => {
    const { router } = await makeRouter()
    const decision = await router.decide({
      prompt: PROMPT,
      privacy: 'public',
      budget: { spentMicros: 0, capMicros: 10_000_000 }
    })
    expect(decision.lane).toBe('cloud')
    expect(decision.provider).toBe('openai')
    expect(decision.model).toBe('gpt-4.1-mini')
    expect(decision.reason).toBe('cloud lane (pinned for public)')
    expect(decision.prefixCacheHit).toBe(false)
    expect(decision.at).toBe(new Date(T0).toISOString())
    expect(decision.estCostMicros).toBeGreaterThan(0)
  })

  it('restricted privacy + closed breakers → local decision with the restricted reason', async () => {
    const { router } = await makeRouter()
    const decision = await router.decide({
      prompt: PROMPT,
      privacy: 'restricted',
      budget: { spentMicros: 0, capMicros: 10_000_000 },
      scopes: [{ scope: 'workflow', ref: 'wf_any' }]
    })
    expect(decision.lane).toBe('local')
    expect(decision.provider).toBe('local')
    expect(decision.model).toBe('phi-4-mini')
    expect(decision.reason).toBe('restricted — local lane by policy')
    // Local spend is free: estCost 0.
    expect(decision.estCostMicros).toBe(0)
    expect(decision.prefixCacheHit).toBe(false)
  })

  it('a simple public prompt degrades to the local lane on cost (complexity gate)', async () => {
    // Without the public pin, low complexity keeps the turn local.
    const { router } = await makeRouter({ policy: policy({ pins: {} }) })
    const decision = await router.decide({
      prompt: 'hi there',
      privacy: 'public',
      budget: { spentMicros: 0, capMicros: 10_000_000 }
    })
    expect(decision.lane).toBe('local')
    expect(decision.reason).toMatch(/^low complexity /)
  })

  it('an open breaker degrades the cloud lane to local with the refusing scope named', async () => {
    const { router, prefix, clock } = await makeRouter({
      caps: { workflowMicros: 1_000, agentMicros: 10_000_000, dailyMicros: 10_000_000 }
    })
    // Trip the workflow breaker under the cheap cap.
    await router.onInferenceComplete({
      prompt: 'seed prompt for the breaker trip',
      provider: 'openai',
      model: 'gpt-4.1-mini',
      costMicros: 1_000,
      scopes: [{ scope: 'workflow', ref: 'wf_1' }]
    })
    expect(await router.spendBreakers().willRefuse('workflow', 'wf_1')).toBe(true)

    const decision = await router.decide({
      prompt: PROMPT,
      privacy: 'public',
      budget: { spentMicros: 0, capMicros: 10_000_000 },
      scopes: [{ scope: 'workflow', ref: 'wf_1' }]
    })
    expect(decision.lane).toBe('local')
    expect(decision.model).toBe('phi-4-mini')
    expect(decision.reason).toBe('cloud refused by spend breaker (workflow:wf_1) — local lane')
    // The local decision still consults the prefix cache (per-model keys —
    // a miss here because nothing was recorded for phi-4-mini).
    expect(decision.prefixCacheHit).toBe(false)
    expect(decision.estCostMicros).toBe(0)
    void prefix
    void clock
  })

  it('an open breaker with NO local offering is PROVIDER_UNAVAILABLE', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const breakers = new SpendBreakers({
      state: createBreakersFile(join(dir, 'b.json')),
      caps: { workflowMicros: 100, agentMicros: 100, dailyMicros: 100 },
      clock: clock.now
    })
    await breakers.ready()
    await breakers.record('workflow', 'wf_1', 100)
    const router = new HybridRouter({
      catalog: staticCatalog([CHEAP_CLOUD, PREMIUM_CLOUD]), // no local model
      policy: policy(),
      breakers,
      prefix: new PrefixCache({ clock: clock.now }),
      clock: clock.now
    })
    await expectReject(
      router.decide({
        prompt: PROMPT,
        privacy: 'public',
        budget: { spentMicros: 0, capMicros: 10_000_000 },
        scopes: [{ scope: 'workflow', ref: 'wf_1' }]
      }),
      'PROVIDER_UNAVAILABLE'
    )
    // Without the breaker the same request goes to the cloud.
    const fine = await router.decide({
      prompt: PROMPT,
      privacy: 'public',
      budget: { spentMicros: 0, capMicros: 10_000_000 }
    })
    expect(fine.lane).toBe('cloud')
  })

  it('breakers cannot force a lane for data the policy already gated local', async () => {
    const { router, breakers } = await makeRouter({
      caps: { workflowMicros: 100, agentMicros: 100, dailyMicros: 100 }
    })
    await breakers.record('workflow', 'wf_1', 100) // trip
    const decision = await router.decide({
      prompt: PROMPT,
      privacy: 'restricted',
      budget: { spentMicros: 0, capMicros: 10_000_000 },
      scopes: [{ scope: 'workflow', ref: 'wf_1' }]
    })
    expect(decision.lane).toBe('local')
    expect(decision.reason).toBe('restricted — local lane by policy')
  })
})

// ---------------------------------------------------------------------------
// Prefix-cache interaction
// ---------------------------------------------------------------------------

describe('HybridRouter — prefix cache adjusts the estimate', () => {
  it('a recorded prompt hits on the deciding model and discounts cached tokens to 10%', async () => {
    const { router, prefix } = await makeRouter()
    // A 100-word prompt: estInputTokens = ceil(chars/4); the recorded
    // prefix covers the full 100 words.
    const prompt = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ')

    await router.onInferenceComplete({
      prompt,
      provider: 'openai',
      model: 'gpt-4.1-mini',
      costMicros: 100_000,
      scopes: [{ scope: 'workflow', ref: 'wf_seed' }]
    })

    const decision = await router.decide({
      prompt,
      privacy: 'public',
      budget: { spentMicros: 0, capMicros: 10_000_000 }
    })
    expect(decision.model).toBe('gpt-4.1-mini')
    expect(decision.prefixCacheHit).toBe(true)

    // Hand-compute: estInputTokens = ceil(prompt.length / 4); the cached
    // mass is the recorded full-level token count (100).
    const estInputTokens = Math.ceil(prompt.length / 4)
    const expected =
      cachedAdjustedCostMicros(CHEAP_CLOUD, estInputTokens, 100, 512)
    expect(decision.estCostMicros).toBe(expected)
    // The hit was booked in the cache's stats.
    expect(prefix.stats().hits).toBe(1)
    expect(prefix.stats().tokensSaved).toBe(100)
    expect(prefix.stats().microsSaved).toBe(
      Math.floor(100 * (100_000 / 100) * (1 - PREFIX_CACHE_HIT_COST_FRACTION))
    )
  })

  it('the same decision without a prior record is a miss with the plain estimate', async () => {
    const { router } = await makeRouter()
    const prompt = 'fresh prompt never seen before by the cache'
    const decision = await router.decide({
      prompt,
      privacy: 'public',
      budget: { spentMicros: 0, capMicros: 10_000_000 }
    })
    expect(decision.prefixCacheHit).toBe(false)
    const estInputTokens = Math.ceil(prompt.length / 4)
    expect(decision.estCostMicros).toBe(
      cachedAdjustedCostMicros(CHEAP_CLOUD, estInputTokens, 0, 512)
    )
  })

  it('a record under one model does not hit a different model', async () => {
    const { router } = await makeRouter()
    const prompt = 'model scoping check prompt with words to embed'
    await router.onInferenceComplete({
      prompt,
      provider: 'local',
      model: 'phi-4-mini',
      costMicros: 0,
      scopes: []
    })
    // Routed to the pinned cloud model — a miss there.
    const cloudDecision = await router.decide({
      prompt,
      privacy: 'public',
      budget: { spentMicros: 0, capMicros: 10_000_000 }
    })
    expect(cloudDecision.model).toBe('gpt-4.1-mini')
    expect(cloudDecision.prefixCacheHit).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Receipt feedback
// ---------------------------------------------------------------------------

describe('HybridRouter — onInferenceComplete feeds the engines', () => {
  it('books spend onto every named breaker scope', async () => {
    const { router, breakers } = await makeRouter()
    await router.onInferenceComplete({
      prompt: 'receipt feedback prompt',
      provider: 'openai',
      model: 'gpt-4.1-mini',
      costMicros: 700,
      scopes: [
        { scope: 'workflow', ref: 'wf_1' },
        { scope: 'agent', ref: 'cwk_1' },
        { scope: 'daily', ref: 'day' }
      ]
    })
    expect((await breakers.state('workflow', 'wf_1')).spentMicros).toBe(700)
    expect((await breakers.state('agent', 'cwk_1')).spentMicros).toBe(700)
    expect((await breakers.state('daily', 'day')).spentMicros).toBe(700)
  })

  it('a zero-cost receipt seeds the prefix cache but books no breaker spend', async () => {
    const { router, breakers } = await makeRouter()
    await router.onInferenceComplete({
      prompt: 'free local inference receipt',
      provider: 'local',
      model: 'phi-4-mini',
      costMicros: 0,
      scopes: [{ scope: 'workflow', ref: 'wf_free' }]
    })
    // Prefix seeded for the local model.
    expect(router.prefixCache().lookup('phi-4-mini', 'free local inference receipt')).not.toBeNull()
    // No breaker state was created (nothing to police at zero cost).
    expect((await breakers.list()).map((b) => b.ref)).toEqual([])
  })

  it('validates the receipt shape', async () => {
    const { router } = await makeRouter()
    await expectReject(
      router.onInferenceComplete({
        prompt: '',
        provider: 'p',
        model: 'm',
        costMicros: 1,
        scopes: []
      }),
      'INVALID_INPUT'
    )
    await expectReject(
      router.onInferenceComplete({
        prompt: 'x',
        provider: '',
        model: 'm',
        costMicros: 1,
        scopes: []
      }),
      'INVALID_INPUT'
    )
    await expectReject(
      router.onInferenceComplete({
        prompt: 'x',
        provider: 'p',
        model: 'm',
        costMicros: -1,
        scopes: []
      }),
      'INVALID_INPUT'
    )
    await expectReject(
      router.onInferenceComplete({
        prompt: 'x',
        provider: 'p',
        model: 'm',
        costMicros: 1,
        scopes: [{ scope: 'bogus' as 'daily', ref: 'r' }]
      }),
      'INVALID_INPUT'
    )
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- contract probe
    await expectReject(router.onInferenceComplete(null as any), 'INVALID_INPUT')
  })

  it('validates the request shape', async () => {
    const { router } = await makeRouter()
    const base = {
      privacy: 'public' as const,
      budget: { spentMicros: 0, capMicros: 100 }
    }
    await expectReject(
      router.decide({ ...base, prompt: '' }),
      'INVALID_INPUT'
    )
    await expectReject(
      router.decide({ ...base, prompt: 'x', privacy: 'secret' as unknown as 'public' }),
      'INVALID_INPUT'
    )
    await expectReject(
      router.decide({ prompt: 'x', privacy: 'public', budget: { spentMicros: -1, capMicros: 1 } }),
      'INVALID_INPUT'
    )
    await expectReject(
      router.decide({
        ...base,
        prompt: 'x',
        scopes: [{ scope: 'bogus' as 'daily', ref: 'r' }]
      }),
      'INVALID_INPUT'
    )
    await expectReject(
      router.decide({ ...base, prompt: 'x', toolsRequired: 'nope' as unknown as string[] }),
      'INVALID_INPUT'
    )
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- contract probe
    await expectReject(router.decide(null as any), 'INVALID_INPUT')
  })
})

// ---------------------------------------------------------------------------
// Policy + status views
// ---------------------------------------------------------------------------

describe('HybridRouter — policy management and status()', () => {
  it('policy() returns a defensive copy; setPolicy swaps at runtime', async () => {
    const { router } = await makeRouter()
    const before = router.policy()
    expect(before.cloudEnabled).toBe(true)

    const mutated = before as { cloudEnabled: boolean }
    mutated.cloudEnabled = false
    expect(router.policy().cloudEnabled).toBe(true) // the copy did not alias

    router.setPolicy({ ...policy(), cloudEnabled: false })
    const decision = await router.decide({
      prompt: PROMPT,
      privacy: 'public',
      budget: { spentMicros: 0, capMicros: 10_000_000 }
    })
    expect(decision.lane).toBe('local')
    expect(decision.reason).toBe('local-only mode (cloud disabled by policy)')
    expect(router.policy().cloudEnabled).toBe(false)
  })

  it('setPolicy validates first: an invalid document leaves the current policy intact', async () => {
    const { router } = await makeRouter()
    expectCode(() => router.setPolicy({ ...policy(), complexityCloudThreshold: 42 }), 'INVALID_INPUT')
    expect(router.policy().complexityCloudThreshold).toBe(0.55)
  })

  it('status() renders the complete router view', async () => {
    const { router } = await makeRouter()
    await router.onInferenceComplete({
      prompt: 'status view prompt with some words',
      provider: 'openai',
      model: 'gpt-4.1-mini',
      costMicros: 500,
      scopes: [{ scope: 'workflow', ref: 'wf_status' }]
    })
    const status = await router.status()
    expect(Object.keys(status).sort()).toEqual(['breakers', 'localLane', 'policy', 'prefixStats'])
    expect(status.localLane).toBe(false)
    expect(status.policy).toEqual(policy())
    expect(status.prefixStats.hits).toBe(0)
    expect(status.prefixStats.entries).toBe(4) // one record × four levels
    expect(status.breakers).toHaveLength(1)
    expect(status.breakers[0]).toMatchObject({
      scope: 'workflow',
      ref: 'wf_status',
      spentMicros: 500
    })

    router.setPolicy({ ...policy(), cloudEnabled: false })
    const localStatus = await router.status()
    expect(localStatus.localLane).toBe(true)
  })

  it('constructor validates its parts', () => {
    const clock = testClock()
    const breakers = new SpendBreakers({
      state: createBreakersFile(join('/tmp', 'si-bogus-breakers.json')),
      caps: DEFAULT_BREAKER_CAPS,
      clock: clock.now
    })
    expectCode(
      () =>
        new HybridRouter({
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- contract probe
          catalog: {} as any,
          policy: policy(),
          breakers,
          prefix: new PrefixCache(),
          clock: clock.now
        }),
      'INVALID_INPUT'
    )
    expectCode(
      () =>
        new HybridRouter({
          catalog: CATALOG,
          policy: policy(),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- contract probe
          breakers: {} as any,
          prefix: new PrefixCache()
        }),
      'INVALID_INPUT'
    )
  })

  it('decides with an empty catalog and rejects unknown models gracefully', async () => {
    const clock = testClock()
    const dir = await makeTmpDir()
    const breakers = new SpendBreakers({
      state: createBreakersFile(join(dir, 'b.json')),
      caps: DEFAULT_BREAKER_CAPS,
      clock: clock.now
    })
    const router = new HybridRouter({
      catalog: staticCatalog([]), // empty catalog
      policy: policy(),
      breakers,
      prefix: new PrefixCache({ clock: clock.now }),
      clock: clock.now
    })
    await expectReject(
      router.decide({
        prompt: 'x',
        privacy: 'public',
        budget: { spentMicros: 0, capMicros: 1 }
      }),
      'PROVIDER_UNAVAILABLE'
    )
  })
})

// ---------------------------------------------------------------------------
// createRouterServices
// ---------------------------------------------------------------------------

describe('createRouterServices', () => {
  it('wires the facade, breakers, prefix cache and the persisted book', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const services = createRouterServices(dir, { catalog: CATALOG, policy: policy(), clock: clock.now })
    expect(services.policy).toEqual(policy())
    expect(await services.breakers.list()).toEqual([])

    await services.router.onInferenceComplete({
      prompt: 'services wiring prompt',
      provider: 'openai',
      model: 'gpt-4.1-mini',
      costMicros: 42,
      scopes: [{ scope: 'daily', ref: 'day' }]
    })
    expect((await services.breakers.state('daily', 'day')).spentMicros).toBe(42)

    // The breaker book landed in the store directory.
    const files = await readdir(dir)
    expect(files).toContain('router-breakers.json')

    // A second services instance over the same store sees the spend.
    const reopened = createRouterServices(dir, { catalog: CATALOG, policy: policy(), clock: clock.now })
    expect((await reopened.breakers.state('daily', 'day')).spentMicros).toBe(42)

    // The envelope is the storage format.
    const raw = JSON.parse(await readFile(join(dir, 'router-breakers.json'), 'utf8')) as {
      siVersion: number
    }
    expect(raw.siVersion).toBe(1)
  })

  it('validates storeDir and the catalog port', () => {
    expectCode(() => createRouterServices('', { catalog: CATALOG }), 'INVALID_INPUT')
    expectCode(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- contract probe
      () => createRouterServices('/tmp/si-x', { catalog: null as any }),
      'INVALID_INPUT'
    )
  })

  it('staticCatalog freezes its snapshot', () => {
    const offering: RouterModelOffering = { ...LOCAL }
    const catalog = staticCatalog([offering])
    const list1 = catalog.listOfferings()
    expect(list1).toHaveLength(1)
    expect(() => {
      ;(list1 as unknown as RouterModelOffering[]).push(PREMIUM_CLOUD)
    }).toThrow()
    expect(catalog.listOfferings()).toHaveLength(1)
    expectCode(() => staticCatalog('nope' as unknown as RouterModelOffering[]), 'INVALID_INPUT')
  })
})

// A tiny write to keep readFile/writeFile imports honest (used above).
void writeFile
