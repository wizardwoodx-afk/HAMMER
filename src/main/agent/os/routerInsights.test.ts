import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  RouterInsights,
  classifyTask,
  estimateTokens,
} from './routerInsights'

describe('classifyTask', () => {
  it('reads a short factual question as a cheap lookup', () => {
    const c = classifyTask('How many days until Friday?')
    expect(c.kind).toBe('quick_lookup')
    expect(c.tier).toBe('low')
  })

  it('reads code work as high tier', () => {
    const c = classifyTask('Debug this TypeScript error in the API endpoint')
    expect(c.kind).toBe('code')
    expect(c.tier).toBe('high')
  })

  it('reads a system redesign as xhigh', () => {
    const c = classifyTask('Redesign the architecture of the whole app')
    expect(c.tier).toBe('xhigh')
  })

  it('reads ordinary writing as medium document work', () => {
    const c = classifyTask('Draft an email to the team about Friday')
    expect(c.kind).toBe('document')
    expect(c.tier).toBe('medium')
  })

  it('bumps one tier for a very long prompt', () => {
    const c = classifyTask('Summarize this: ' + 'word '.repeat(600))
    expect(c.tier).toBe('high')
    expect(c.reasons).toContain('long prompt')
  })
})

describe('RouterInsights plans', () => {
  let dir: string
  let router: RouterInsights

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'si-router-'))
    router = new RouterInsights(dir)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('plans Home local-first and clamps to the medium ceiling', () => {
    const plan = router.plan('personal', 'Redesign the architecture of the whole app')
    expect(plan.providerTier).toBe('tier1_local')
    expect(plan.tierWanted).toBe('xhigh')
    expect(plan.tier).toBe('medium')
    expect(plan.clamped).toBe(true)
  })

  it('plans sensitive Work content on the confidential tier', () => {
    const plan = router.plan('work', 'Draft a letter about the contract terms')
    expect(plan.providerTier).toBe('tier3_confidential_tee')
  })

  it('records plans and summarizes estimated cost', () => {
    router.plan('work', 'How many days until Friday?')
    router.plan('work', 'Debug this Python script')
    const summary = router.summarize()
    expect(summary.totalPlans).toBe(2)
    expect(summary.byMind.work).toBe(2)
    expect(summary.byTier.low).toBe(1)
    expect(summary.estCostUsdTotal).toBeGreaterThan(0)
    expect(summary.last[0]?.tier).toBe('high')
  })

  it('persists a raised ceiling across instances', () => {
    router.setCeiling('personal', 'xhigh')
    const again = new RouterInsights(dir)
    const plan = again.plan('personal', 'Redesign the architecture of the whole app')
    expect(plan.tier).toBe('xhigh')
    expect(plan.clamped).toBe(false)
  })

  it('estimates more tokens for heavier tiers', () => {
    expect(estimateTokens('hello', 'xhigh')).toBeGreaterThan(estimateTokens('hello', 'low'))
  })
})
