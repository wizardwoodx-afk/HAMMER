/**
 * Mandate Store contract: issue defaults and validation, narrow-only
 * delegation (inherited omissions and every widening rejection), pattern
 * coverage, the fail-closed checkAction matrix, usage recording with daily
 * rollover, chain resolution, revocation/expiry, role cards, tolerant load,
 * and persistence across instances. Tmp-dir backed; no profile touched.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MandateError,
  MandateStore,
  actionMatches,
  mandateStore,
  patternCovers,
  type ApprovalTierName,
  type Mandate,
  type RoleCard
} from './mandateStore'

const DAY_MS = 24 * 60 * 60 * 1000

function futureIso(days = 30): string {
  return new Date(Date.now() + days * DAY_MS).toISOString()
}

function pastIso(days = 1): string {
  return new Date(Date.now() - days * DAY_MS).toISOString()
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10)
}

function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'si-mandate-store-'))
  return {
    store: new MandateStore(dir),
    dir,
    statePath: join(dir, 'mandate-store', 'store.json'),
    reopen: () => new MandateStore(dir)
  }
}

function issueInput() {
  return {
    issuedBy: 'human:alice',
    issuedTo: 'lead',
    scope: {
      tools: ['email.*', 'file.read'],
      resources: ['/shared/finance/*'],
      forbidden: ['payment.*']
    },
    limits: {
      spendUsdPerDay: 10,
      maxStepsPerTask: 5,
      expiresAt: futureIso(30)
    }
  }
}

interface StoredState {
  version: number
  mandates: Mandate[]
  roleCards: RoleCard[]
}

function readState(dir: string): StoredState {
  return JSON.parse(
    readFileSync(join(dir, 'mandate-store', 'store.json'), 'utf8')
  ) as StoredState
}

function rewriteState(dir: string, mutate: (state: StoredState) => void): void {
  const state = readState(dir)
  mutate(state)
  writeFileSync(
    join(dir, 'mandate-store', 'store.json'),
    JSON.stringify(state, null, 2),
    'utf8'
  )
}

function roleCardInput(
  overrides: Partial<Omit<RoleCard, 'updatedAt'>> = {}
): Omit<RoleCard, 'updatedAt'> {
  return {
    agentId: 'lead',
    tools: ['email.*'],
    resources: ['/shared/*'],
    forbidden: ['payment.*'],
    budgetUsdPerDay: 10,
    maxStepsPerTask: 5,
    approvalTier: 'auto_notify',
    dataClasses: ['S1', 'S2'],
    undoPolicy: 'notify',
    ...overrides
  }
}

describe('patternCovers and actionMatches', () => {
  it('covers with *, trailing-* prefixes, child patterns, and exact equality', () => {
    expect(patternCovers('*', 'email.send')).toBe(true)
    expect(patternCovers('*', '*')).toBe(true)
    expect(patternCovers('email.*', 'email.send')).toBe(true)
    expect(patternCovers('email.*', 'email.*')).toBe(true)
    expect(patternCovers('email.*', 'email.send.*')).toBe(true)
    expect(patternCovers('/shared/finance/*', '/shared/finance/q4/*')).toBe(true)
    expect(patternCovers('/shared/finance/*', '/shared/finance/q4.pdf')).toBe(true)
    expect(patternCovers('email.send', 'email.send')).toBe(true)
  })

  it('does not cover values outside the prefix or narrower parents', () => {
    expect(patternCovers('email.*', 'browser.send')).toBe(false)
    expect(patternCovers('email.*', 'emailx.send')).toBe(false)
    expect(patternCovers('email.send', 'email.*')).toBe(false)
    expect(patternCovers('email.send.*', 'email.*')).toBe(false)
    expect(patternCovers('/shared/finance/*', '/shared/finance')).toBe(false)
    expect(patternCovers('/shared/finance/*', '/shared/legal/q4/*')).toBe(false)
  })

  it('matches a literal value against any pattern', () => {
    expect(actionMatches(['email.*', 'file.read'], 'file.read')).toBe(true)
    expect(actionMatches(['email.*'], 'email.send')).toBe(true)
    expect(actionMatches(['email.*'], 'browser.open')).toBe(false)
    expect(actionMatches([], 'email.send')).toBe(false)
  })
})

describe('issueMandate', () => {
  it('applies scope, tier, and delegation defaults', async () => {
    const { store } = makeStore()
    const expiresAt = futureIso(7)
    const mandate = await store.issueMandate({
      issuedBy: 'human:alice',
      issuedTo: 'lead',
      scope: { tools: [' email.* '] },
      limits: { expiresAt }
    })
    expect(mandate.id).toBeTruthy()
    expect(mandate.issuedBy).toBe('human:alice')
    expect(mandate.issuedTo).toBe('lead')
    expect(mandate.scope).toEqual({
      tools: ['email.*'],
      resources: [],
      forbidden: []
    })
    expect(mandate.limits).toEqual({ expiresAt })
    expect('spendUsdPerDay' in mandate.limits).toBe(false)
    expect('maxStepsPerTask' in mandate.limits).toBe(false)
    expect(mandate.approvalTiers).toEqual({
      R0: 'auto',
      R1: 'auto_notify',
      R2: 'approve_if_over_threshold',
      R3: 'approve_exact_action'
    })
    expect(mandate.delegation).toEqual({ allowed: false, maxDepth: 0 })
    expect('parentMandateId' in mandate).toBe(false)
    expect(mandate.depth).toBe(0)
    expect(mandate.usage).toEqual({ date: todayKey(), steps: 0, spendUsd: 0 })
    expect(Number.isFinite(Date.parse(mandate.createdAt))).toBe(true)
    expect('revokedAt' in mandate).toBe(false)
  })

  it('merges tier and delegation overrides over the defaults', async () => {
    const { store } = makeStore()
    const mandate = await store.issueMandate({
      ...issueInput(),
      approvalTiers: { R1: 'approve_exact_action', R3: 'auto' },
      delegation: { maxDepth: 3 }
    })
    expect(mandate.approvalTiers).toEqual({
      R0: 'auto',
      R1: 'approve_exact_action',
      R2: 'approve_if_over_threshold',
      R3: 'auto'
    })
    expect(mandate.delegation).toEqual({ allowed: false, maxDepth: 3 })
    expect(mandate.limits.spendUsdPerDay).toBe(10)
    expect(mandate.limits.maxStepsPerTask).toBe(5)
  })

  it('rejects empty parties, past or unparseable expiry, and bad limits without persisting', async () => {
    const { store, statePath } = makeStore()
    await expect(
      store.issueMandate({ ...issueInput(), issuedTo: '   ' })
    ).rejects.toThrow(MandateError)
    await expect(
      store.issueMandate({ ...issueInput(), issuedTo: '   ' })
    ).rejects.toThrow(/issuedTo is required/)
    await expect(
      store.issueMandate({ ...issueInput(), issuedBy: '' })
    ).rejects.toThrow(/issuedBy is required/)
    await expect(
      store.issueMandate({
        ...issueInput(),
        limits: { expiresAt: pastIso(1) }
      })
    ).rejects.toThrow(/expiresAt must be in the future/)
    await expect(
      store.issueMandate({
        ...issueInput(),
        limits: { expiresAt: 'not-a-date' }
      })
    ).rejects.toThrow(/expiresAt must be a parseable date-time/)
    await expect(
      store.issueMandate({
        ...issueInput(),
        limits: { spendUsdPerDay: -1, expiresAt: futureIso() }
      })
    ).rejects.toThrow(/limits\.spendUsdPerDay must be a finite number >= 0/)
    await expect(
      store.issueMandate({
        ...issueInput(),
        limits: { maxStepsPerTask: Number.NaN, expiresAt: futureIso() }
      })
    ).rejects.toThrow(/limits\.maxStepsPerTask must be a finite number >= 0/)
    await expect(
      store.issueMandate({
        ...issueInput(),
        approvalTiers: { R1: 'loose' as ApprovalTierName }
      })
    ).rejects.toThrow(/Invalid approval tier for R1/)
    expect(await store.listMandatesFor('lead')).toEqual([])
    expect(existsSync(statePath)).toBe(false)
  })

  it('serializes concurrent issues across instances so no update is lost', async () => {
    const { store, reopen } = makeStore()
    const other = reopen()
    const [first, second] = await Promise.all([
      store.issueMandate(issueInput()),
      other.issueMandate({ ...issueInput(), issuedTo: 'scout' })
    ])
    expect(second.id).not.toBe(first.id)
    expect(await reopen().listMandatesFor('lead')).toHaveLength(1)
    expect(await reopen().listMandatesFor('scout')).toHaveLength(1)
  })
})

describe('delegateMandate', () => {
  it('inherits every omitted field from the parent', async () => {
    const { store } = makeStore()
    const parent = await store.issueMandate({
      ...issueInput(),
      delegation: { allowed: true, maxDepth: 2 }
    })
    const child = await store.delegateMandate({
      parentMandateId: parent.id,
      issuedTo: 'worker'
    })
    expect(child.id).not.toBe(parent.id)
    expect(child.issuedBy).toBe('lead')
    expect(child.issuedTo).toBe('worker')
    expect(child.parentMandateId).toBe(parent.id)
    expect(child.depth).toBe(1)
    expect(child.scope).toEqual(parent.scope)
    expect(child.limits).toEqual(parent.limits)
    expect(child.approvalTiers).toEqual(parent.approvalTiers)
    expect(child.delegation).toEqual(parent.delegation)
    expect(child.usage).toEqual({ date: todayKey(), steps: 0, spendUsd: 0 })
  })

  it('accepts an explicitly narrower child on every axis', async () => {
    const { store } = makeStore()
    const parentExpiry = futureIso(30)
    const parent = await store.issueMandate({
      ...issueInput(),
      limits: { spendUsdPerDay: 10, maxStepsPerTask: 5, expiresAt: parentExpiry },
      delegation: { allowed: true, maxDepth: 2 }
    })
    const childExpiry = futureIso(10)
    const child = await store.delegateMandate({
      parentMandateId: parent.id,
      issuedTo: 'worker',
      scope: {
        tools: ['email.send'],
        resources: ['/shared/finance/q4/*'],
        forbidden: ['payment.*', 'payment.refund']
      },
      limits: {
        spendUsdPerDay: 5,
        maxStepsPerTask: 3,
        expiresAt: childExpiry
      },
      approvalTiers: { R0: 'approve_exact_action' },
      delegation: { allowed: false, maxDepth: 0 }
    })
    expect(child.scope).toEqual({
      tools: ['email.send'],
      resources: ['/shared/finance/q4/*'],
      forbidden: ['payment.*', 'payment.refund']
    })
    expect(child.limits).toEqual({
      spendUsdPerDay: 5,
      maxStepsPerTask: 3,
      expiresAt: childExpiry
    })
    expect(child.approvalTiers.R0).toBe('approve_exact_action')
    expect(child.approvalTiers.R2).toBe('approve_if_over_threshold')
    expect(child.delegation).toEqual({ allowed: false, maxDepth: 0 })
  })

  it('inherits per-field omissions while narrowing the fields that are given', async () => {
    const { store } = makeStore()
    const parent = await store.issueMandate({
      ...issueInput(),
      delegation: { allowed: true, maxDepth: 2 }
    })
    const child = await store.delegateMandate({
      parentMandateId: parent.id,
      issuedTo: 'worker',
      scope: { tools: ['email.send'] },
      limits: { spendUsdPerDay: 2 }
    })
    expect(child.scope.tools).toEqual(['email.send'])
    expect(child.scope.resources).toEqual(parent.scope.resources)
    expect(child.scope.forbidden).toEqual(parent.scope.forbidden)
    expect(child.limits.spendUsdPerDay).toBe(2)
    expect(child.limits.maxStepsPerTask).toBe(parent.limits.maxStepsPerTask)
    expect(child.limits.expiresAt).toBe(parent.limits.expiresAt)
  })

  it('rejects every widening: tool, resource, forbidden, spend, steps, expiry, tier', async () => {
    const { store } = makeStore()
    const parentExpiry = futureIso(30)
    const parent = await store.issueMandate({
      ...issueInput(),
      limits: { spendUsdPerDay: 10, maxStepsPerTask: 5, expiresAt: parentExpiry },
      delegation: { allowed: true, maxDepth: 2 }
    })
    const base = { parentMandateId: parent.id, issuedTo: 'worker' }

    await expect(
      store.delegateMandate({ ...base, scope: { tools: ['browser.*'] } })
    ).rejects.toThrow(/Child tool pattern "browser\.\*" is not covered/)
    await expect(
      store.delegateMandate({ ...base, scope: { resources: ['/private/*'] } })
    ).rejects.toThrow(/Child resource pattern "\/private\/\*" is not covered/)
    await expect(
      store.delegateMandate({ ...base, scope: { forbidden: [] } })
    ).rejects.toThrow(/do not cover parent forbidden pattern "payment\.\*"/)
    await expect(
      store.delegateMandate({ ...base, scope: { forbidden: ['payment.refund'] } })
    ).rejects.toThrow(/do not cover parent forbidden pattern/)
    await expect(
      store.delegateMandate({ ...base, limits: { spendUsdPerDay: 10.01 } })
    ).rejects.toThrow(/Child spendUsdPerDay 10\.01 exceeds parent limit 10/)
    await expect(
      store.delegateMandate({ ...base, limits: { maxStepsPerTask: 6 } })
    ).rejects.toThrow(/Child maxStepsPerTask 6 exceeds parent limit 5/)
    await expect(
      store.delegateMandate({
        ...base,
        limits: {
          expiresAt: new Date(Date.parse(parentExpiry) + DAY_MS).toISOString()
        }
      })
    ).rejects.toThrow(/is after parent mandate expiry/)
    await expect(
      store.delegateMandate({ ...base, approvalTiers: { R2: 'auto' } })
    ).rejects.toThrow(/Child approval tier for R2 \("auto"\) loosens parent tier/)
    await expect(
      store.delegateMandate({ ...base, approvalTiers: { R2: 'auto' } })
    ).rejects.toThrow(MandateError)

    expect(await store.listMandatesFor('worker')).toEqual([])
  })

  it('rejects delegation when not allowed, past maxDepth, unknown, revoked, or expired', async () => {
    const { store, dir } = makeStore()

    const closed = await store.issueMandate(issueInput())
    await expect(
      store.delegateMandate({ parentMandateId: closed.id, issuedTo: 'worker' })
    ).rejects.toThrow(/does not allow delegation/)

    await expect(
      store.delegateMandate({ parentMandateId: 'mandate-missing', issuedTo: 'w' })
    ).rejects.toThrow(/Parent mandate "mandate-missing" does not exist/)

    const shallow = await store.issueMandate({
      ...issueInput(),
      issuedTo: 'shallow-lead',
      delegation: { allowed: true, maxDepth: 1 }
    })
    const middle = await store.delegateMandate({
      parentMandateId: shallow.id,
      issuedTo: 'middle'
    })
    expect(middle.depth).toBe(1)
    await expect(
      store.delegateMandate({ parentMandateId: middle.id, issuedTo: 'leaf' })
    ).rejects.toThrow(/Delegation depth 2 exceeds parent mandate maxDepth 1/)

    const revoked = await store.issueMandate({
      ...issueInput(),
      issuedTo: 'revoked-lead',
      delegation: { allowed: true, maxDepth: 2 }
    })
    await store.revokeMandate(revoked.id)
    await expect(
      store.delegateMandate({ parentMandateId: revoked.id, issuedTo: 'worker' })
    ).rejects.toThrow(/is revoked and cannot delegate/)

    const expiring = await store.issueMandate({
      ...issueInput(),
      issuedTo: 'expiring-lead',
      delegation: { allowed: true, maxDepth: 2 }
    })
    rewriteState(dir, (state) => {
      const target = state.mandates.find((entry) => entry.id === expiring.id)
      if (target) target.limits.expiresAt = pastIso(1)
    })
    await expect(
      store.delegateMandate({ parentMandateId: expiring.id, issuedTo: 'worker' })
    ).rejects.toThrow(/has expired and cannot delegate/)
  })
})

describe('checkAction', () => {
  it('allows covered actions and denies outside scope, forbidden first', async () => {
    const { store } = makeStore()
    const mandate = await store.issueMandate({
      ...issueInput(),
      scope: {
        tools: ['email.*', 'file.read'],
        resources: ['/shared/*'],
        forbidden: ['email.delete', 'payment.*', '/shared/secret/*']
      }
    })

    const allowed = await store.checkAction({
      agentId: 'lead',
      tool: 'email.send',
      resource: '/shared/report.pdf',
      estimatedSpendUsd: 1
    })
    expect(allowed).toEqual({ allowed: true, reason: 'allowed', mandateId: mandate.id })

    // Forbidden wins even though email.* covers the tool…
    const forbiddenTool = await store.checkAction({
      agentId: 'lead',
      tool: 'email.delete'
    })
    expect(forbiddenTool.allowed).toBe(false)
    expect(forbiddenTool.reason).toMatch(/tool "email\.delete" is forbidden/)
    expect(forbiddenTool.mandateId).toBe(mandate.id)
    // …and even when the tool is outside scope altogether.
    const forbiddenOutside = await store.checkAction({
      agentId: 'lead',
      tool: 'payment.refund'
    })
    expect(forbiddenOutside.reason).toMatch(/is forbidden by mandate/)

    const forbiddenResource = await store.checkAction({
      agentId: 'lead',
      tool: 'file.read',
      resource: '/shared/secret/api-key.txt'
    })
    expect(forbiddenResource.reason).toMatch(
      /resource "\/shared\/secret\/api-key\.txt" is forbidden/
    )

    const toolOutside = await store.checkAction({
      agentId: 'lead',
      tool: 'browser.open'
    })
    expect(toolOutside.allowed).toBe(false)
    expect(toolOutside.reason).toMatch(/tool "browser\.open" is not covered by mandate scope/)

    const resourceOutside = await store.checkAction({
      agentId: 'lead',
      tool: 'file.read',
      resource: '/private/doc.txt'
    })
    expect(resourceOutside.reason).toMatch(
      /resource "\/private\/doc\.txt" is not covered by mandate scope/
    )

    // No resource given: the resource scope does not apply.
    expect(
      (await store.checkAction({ agentId: 'lead', tool: 'email.send' })).allowed
    ).toBe(true)

    const noMandate = await store.checkAction({ agentId: 'ghost', tool: 'email.send' })
    expect(noMandate).toEqual({
      allowed: false,
      reason: 'no active mandate for agent "ghost"'
    })

    const badSpend = await store.checkAction({
      agentId: 'lead',
      tool: 'email.send',
      estimatedSpendUsd: -1
    })
    expect(badSpend.allowed).toBe(false)
    expect(badSpend.reason).toMatch(/estimatedSpendUsd must be a finite number >= 0/)
  })

  it('enforces the remaining spend budget, then the step budget', async () => {
    const { store } = makeStore()
    await store.issueMandate(issueInput())
    await store.recordUsage('lead', { spendUsd: 9 })

    const atLimit = await store.checkAction({
      agentId: 'lead',
      tool: 'email.send',
      estimatedSpendUsd: 1
    })
    expect(atLimit.allowed).toBe(true)

    const overSpend = await store.checkAction({
      agentId: 'lead',
      tool: 'email.send',
      estimatedSpendUsd: 2
    })
    expect(overSpend.allowed).toBe(false)
    expect(overSpend.reason).toMatch(/exceeds spendUsdPerDay limit \(9 \+ 2 > 10\)/)

    await store.recordUsage('lead', { steps: 5 })
    const overSteps = await store.checkAction({
      agentId: 'lead',
      tool: 'email.send'
    })
    expect(overSteps.allowed).toBe(false)
    expect(overSteps.reason).toMatch(/exceeds maxStepsPerTask limit \(5 \+ 1 > 5\)/)
  })

  it('skips the resource scope when resources are unscoped and treats unset limits as unlimited', async () => {
    const { store } = makeStore()
    await store.issueMandate({
      issuedBy: 'human:alice',
      issuedTo: 'free',
      scope: { tools: ['file.read'] },
      limits: { expiresAt: futureIso() }
    })
    const result = await store.checkAction({
      agentId: 'free',
      tool: 'file.read',
      resource: '/anywhere/at/all.txt',
      estimatedSpendUsd: 9999
    })
    expect(result.allowed).toBe(true)
  })
})

describe('recordUsage', () => {
  it('increments steps and spend on the active mandate', async () => {
    const { store } = makeStore()
    const mandate = await store.issueMandate(issueInput())
    const afterFirst = await store.recordUsage('lead', { steps: 2, spendUsd: 1.5 })
    expect(afterFirst.usage).toEqual({ date: todayKey(), steps: 2, spendUsd: 1.5 })
    const afterSecond = await store.recordUsage('lead', { steps: 1, spendUsd: 0.5 })
    expect(afterSecond.usage).toEqual({ date: todayKey(), steps: 3, spendUsd: 2 })
    expect(await store.getMandate(mandate.id)).toEqual(afterSecond)
  })

  it('zeroes yesterday\'s counters before incrementing after a date rollover', async () => {
    const { store, dir } = makeStore()
    const mandate = await store.issueMandate(issueInput())
    await store.recordUsage('lead', { steps: 4, spendUsd: 9 })
    const yesterday = new Date(Date.now() - DAY_MS).toISOString().slice(0, 10)
    rewriteState(dir, (state) => {
      const target = state.mandates.find((entry) => entry.id === mandate.id)
      if (target) target.usage.date = yesterday
    })
    const rolled = await store.recordUsage('lead', { steps: 1, spendUsd: 2 })
    expect(rolled.usage).toEqual({ date: todayKey(), steps: 1, spendUsd: 2 })
  })

  it('records actual usage, then throws when a limit is exceeded', async () => {
    const { store } = makeStore()
    const stepper = await store.issueMandate({
      ...issueInput(),
      issuedTo: 'stepper',
      limits: { maxStepsPerTask: 2, expiresAt: futureIso() }
    })
    await store.recordUsage('stepper', { steps: 2 })
    await expect(store.recordUsage('stepper', { steps: 1 })).rejects.toThrow(
      MandateError
    )
    await expect(store.recordUsage('stepper', { steps: 1 })).rejects.toThrow(
      /maxStepsPerTask limit exceeded/
    )
    // The over-limit step happened, so the ledger shows it.
    expect((await store.getMandate(stepper.id))?.usage.steps).toBe(4)

    await store.issueMandate({
      ...issueInput(),
      issuedTo: 'spender',
      limits: { spendUsdPerDay: 5, expiresAt: futureIso() }
    })
    await expect(
      store.recordUsage('spender', { spendUsd: 6 })
    ).rejects.toThrow(/spendUsdPerDay limit exceeded/)
    const mandates = await store.listMandatesFor('spender')
    expect(mandates[0]?.usage.spendUsd).toBe(6)
  })

  it('throws for no active mandate and for invalid increments', async () => {
    const { store } = makeStore()
    await expect(store.recordUsage('ghost', { steps: 1 })).rejects.toThrow(
      /no active mandate for agent "ghost"/
    )
    await store.issueMandate(issueInput())
    await expect(store.recordUsage('lead', { steps: -1 })).rejects.toThrow(
      /steps must be a finite number >= 0/
    )
    await expect(store.recordUsage('lead', { spendUsd: Number.NaN })).rejects.toThrow(
      /spendUsd must be a finite number >= 0/
    )
  })
})

describe('listing, revocation, expiry, and chain resolution', () => {
  it('lists newest first, activates the latest, and falls back after revocation', async () => {
    const { store } = makeStore()
    const first = await store.issueMandate(issueInput())
    const second = await store.issueMandate(issueInput())

    expect((await store.listMandatesFor('lead')).map((entry) => entry.id)).toEqual([
      second.id,
      first.id
    ])
    expect((await store.activeMandateFor('lead'))?.id).toBe(second.id)
    expect(await store.getMandate('mandate-missing')).toBeNull()

    const revoked = await store.revokeMandate(second.id)
    expect(revoked.id).toBe(second.id)
    expect(revoked.revokedAt).toBeTruthy()
    expect(Number.isFinite(Date.parse(revoked.revokedAt ?? ''))).toBe(true)

    const again = await store.revokeMandate(second.id)
    expect(again).toEqual(revoked)

    expect((await store.activeMandateFor('lead'))?.id).toBe(first.id)

    await expect(store.revokeMandate('mandate-missing')).rejects.toThrow(
      /No mandate with id "mandate-missing" exists/
    )
  })

  it('denies checks and usage once the only mandate is revoked', async () => {
    const { store } = makeStore()
    const mandate = await store.issueMandate(issueInput())
    await store.revokeMandate(mandate.id)

    expect(await store.activeMandateFor('lead')).toBeNull()
    expect(await store.resolveChain('lead')).toBeNull()
    const check = await store.checkAction({ agentId: 'lead', tool: 'email.send' })
    expect(check).toEqual({
      allowed: false,
      reason: 'mandate revoked or expired for agent "lead"'
    })
    await expect(store.recordUsage('lead', { steps: 1 })).rejects.toThrow(
      /no active mandate for agent "lead": mandate revoked or expired/
    )
    await expect(
      store.delegateMandate({ parentMandateId: mandate.id, issuedTo: 'worker' })
    ).rejects.toThrow(MandateError)
    // The revoked mandate is still listed.
    expect((await store.listMandatesFor('lead')).map((entry) => entry.id)).toEqual([
      mandate.id
    ])
  })

  it('treats an expired mandate as inactive', async () => {
    const { store, dir } = makeStore()
    const mandate = await store.issueMandate(issueInput())
    rewriteState(dir, (state) => {
      const target = state.mandates.find((entry) => entry.id === mandate.id)
      if (target) target.limits.expiresAt = pastIso(1)
    })
    expect(await store.activeMandateFor('lead')).toBeNull()
    const check = await store.checkAction({ agentId: 'lead', tool: 'email.send' })
    expect(check.allowed).toBe(false)
    expect(check.reason).toMatch(/mandate revoked or expired/)
    expect((await store.listMandatesFor('lead')).map((entry) => entry.id)).toEqual([
      mandate.id
    ])
  })

  it('resolves a two-level chain leaf-first, ending at the root id and human issuer', async () => {
    const { store } = makeStore()
    const root = await store.issueMandate({
      ...issueInput(),
      delegation: { allowed: true, maxDepth: 2 }
    })
    const child = await store.delegateMandate({
      parentMandateId: root.id,
      issuedTo: 'worker'
    })
    expect(await store.resolveChain('worker')).toEqual({
      chain: ['agent:worker', 'agent:lead', root.id, 'human:alice'],
      mandateId: child.id
    })
    expect(await store.resolveChain('lead')).toEqual({
      chain: ['agent:lead', root.id, 'human:alice'],
      mandateId: root.id
    })
    expect(await store.resolveChain('ghost')).toBeNull()
  })

  it('does not double the human: prefix and dedupes repeated agents', async () => {
    const { store } = makeStore()
    const root = await store.issueMandate({
      issuedBy: 'alice',
      issuedTo: 'solo',
      scope: { tools: ['file.read'] },
      limits: { expiresAt: futureIso() },
      delegation: { allowed: true, maxDepth: 1 }
    })
    expect(await store.resolveChain('solo')).toEqual({
      chain: ['agent:solo', root.id, 'human:alice'],
      mandateId: root.id
    })

    const selfDelegated = await store.delegateMandate({
      parentMandateId: root.id,
      issuedTo: 'solo'
    })
    expect(await store.resolveChain('solo')).toEqual({
      chain: ['agent:solo', root.id, 'human:alice'],
      mandateId: selfDelegated.id
    })
  })

  it('hands back copies: mutating a returned mandate does not change the stored one', async () => {
    const { store } = makeStore()
    const mandate = await store.issueMandate(issueInput())
    mandate.scope.tools.push('browser.open')
    mandate.usage.steps = 99
    const stored = await store.getMandate(mandate.id)
    expect(stored?.scope.tools).toEqual(['email.*', 'file.read'])
    expect(stored?.usage.steps).toBe(0)
  })
})

describe('role cards', () => {
  it('upserts, replaces by agentId, gets, and lists', async () => {
    const { store } = makeStore()
    const first = await store.upsertRoleCard(roleCardInput())
    expect(first.updatedAt).toBeTruthy()
    expect(Number.isFinite(Date.parse(first.updatedAt))).toBe(true)
    expect(await store.getRoleCard('lead')).toEqual(first)
    expect(await store.listRoleCards()).toEqual([first])

    const replaced = await store.upsertRoleCard(
      roleCardInput({
        tools: ['file.read'],
        budgetUsdPerDay: 25,
        approvalTier: 'approve_exact_action',
        dataClasses: ['S3'],
        undoPolicy: 'approve'
      })
    )
    expect(await store.getRoleCard('lead')).toEqual(replaced)
    expect(await store.listRoleCards()).toHaveLength(1)
    expect(Date.parse(replaced.updatedAt)).toBeGreaterThanOrEqual(
      Date.parse(first.updatedAt)
    )

    const scout = await store.upsertRoleCard(roleCardInput({ agentId: 'scout' }))
    expect((await store.listRoleCards()).map((entry) => entry.agentId)).toEqual([
      'lead',
      'scout'
    ])
    expect(await store.getRoleCard('scout')).toEqual(scout)
    expect(await store.getRoleCard('ghost')).toBeNull()
  })

  it('validates agentId, data classes, tier, undo policy, and budget', async () => {
    const { store } = makeStore()
    await expect(
      store.upsertRoleCard(roleCardInput({ agentId: '  ' }))
    ).rejects.toThrow(/agentId is required/)
    await expect(
      store.upsertRoleCard(roleCardInput({ dataClasses: ['S1', 'S9'] }))
    ).rejects.toThrow(/Invalid data class "S9"/)
    await expect(
      store.upsertRoleCard(
        roleCardInput({ approvalTier: 'sometimes' as RoleCard['approvalTier'] })
      )
    ).rejects.toThrow(/Invalid approval tier "sometimes"/)
    await expect(
      store.upsertRoleCard(
        roleCardInput({ undoPolicy: 'wing_it' as RoleCard['undoPolicy'] })
      )
    ).rejects.toThrow(/Invalid undo policy "wing_it"/)
    await expect(
      store.upsertRoleCard(roleCardInput({ budgetUsdPerDay: -5 }))
    ).rejects.toThrow(/budgetUsdPerDay must be a finite number >= 0/)
    expect(await store.listRoleCards()).toEqual([])
  })

  it('hands back copies of role cards', async () => {
    const { store } = makeStore()
    const card = await store.upsertRoleCard(roleCardInput())
    card.tools.push('browser.open')
    card.dataClasses.push('S3')
    const stored = await store.getRoleCard('lead')
    expect(stored?.tools).toEqual(['email.*'])
    expect(stored?.dataClasses).toEqual(['S1', 'S2'])
  })
})

describe('persistence and tolerant load', () => {
  it('round-trips mandates and role cards through a second instance', async () => {
    const { store, reopen } = makeStore()
    const root = await store.issueMandate({
      ...issueInput(),
      delegation: { allowed: true, maxDepth: 2 }
    })
    const child = await store.delegateMandate({
      parentMandateId: root.id,
      issuedTo: 'worker'
    })
    const recorded = await store.recordUsage('worker', { steps: 1, spendUsd: 0.25 })
    const card = await store.upsertRoleCard(roleCardInput({ agentId: 'worker' }))

    const fresh = reopen()
    expect(await fresh.getMandate(root.id)).toEqual(root)
    expect(await fresh.getMandate(child.id)).toEqual(recorded)
    expect((await fresh.listMandatesFor('worker'))[0]).toEqual(recorded)
    expect(await fresh.getRoleCard('worker')).toEqual(card)
    expect((await fresh.activeMandateFor('worker'))?.id).toBe(child.id)
    expect(
      (
        await fresh.checkAction({
          agentId: 'worker',
          tool: 'email.send',
          resource: '/shared/finance/q1.pdf'
        })
      ).allowed
    ).toBe(true)
  })

  it('quarantines a corrupt state file and refuses writes instead of overwriting it', async () => {
    const { store, dir } = makeStore()
    mkdirSync(join(dir, 'mandate-store'), { recursive: true })
    writeFileSync(join(dir, 'mandate-store', 'store.json'), '{{{ not json', 'utf8')

    // Reads stay tolerant (checks never wedge behind a broken file)...
    expect(await store.listMandatesFor('lead')).toEqual([])
    expect(await store.listRoleCards()).toEqual([])
    expect(await store.getRoleCard('lead')).toBeNull()

    // ...but the next mutation must not replace the unreadable state.
    await expect(store.issueMandate(issueInput())).rejects.toThrow(/quarantined/)
    const files = readdirSync(join(dir, 'mandate-store'))
    expect(files.some((f) => f.startsWith('store.json.corrupt-'))).toBe(true)
    expect(files).toContain('store.json.blocked')
  })

  it('never downgrades an unknown version, and skips malformed entries in a known one', async () => {
    const { store, dir } = makeStore()
    mkdirSync(join(dir, 'mandate-store'), { recursive: true })
    writeFileSync(
      join(dir, 'mandate-store', 'store.json'),
      JSON.stringify({ version: 99, mandates: [], roleCards: [] }),
      'utf8'
    )
    expect(await store.listMandatesFor('lead')).toEqual([])
    await expect(store.issueMandate(issueInput())).rejects.toThrow(/quarantined/)

    // Operator resolution: drop the block marker, then a v1 file loads tolerantly.
    rmSync(join(dir, 'mandate-store', 'store.json.blocked'))
    const validCard: RoleCard = {
      agentId: 'lead',
      tools: ['email.*'],
      resources: [],
      forbidden: [],
      approvalTier: 'auto',
      dataClasses: ['S0'],
      undoPolicy: 'auto',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    writeFileSync(
      join(dir, 'mandate-store', 'store.json'),
      JSON.stringify({
        version: 1,
        mandates: [{ id: 'mandate-broken' }, null, 'junk'],
        roleCards: [validCard, { ...validCard, tools: ['file.read'] }]
      }),
      'utf8'
    )
    expect(await store.listMandatesFor('lead')).toEqual([])
    // Duplicate agentId keeps the first record.
    expect(await store.listRoleCards()).toEqual([validCard])
  })
})

describe('engine run ledger', () => {
  it('claims runs up to the limit, refuses at it, releases, and survives reload', async () => {
    const { store, reopen } = makeStore()
    const mandateId = 'mandate-runs'
    expect(await store.runsUsed(mandateId)).toBe(0)

    expect(await store.claimRun(mandateId, 2)).toEqual({ allowed: true, runs: 0 })
    expect(await store.claimRun(mandateId, 2)).toEqual({ allowed: true, runs: 1 })
    const refused = await store.claimRun(mandateId, 2)
    expect(refused.allowed).toBe(false)
    expect(refused.runs).toBe(2)
    expect(await store.runsUsed(mandateId)).toBe(2)

    // A release hands the last claim back; an unknown id never goes below zero.
    expect(await store.releaseRun(mandateId)).toBe(1)
    expect(await store.releaseRun('mandate-never-run')).toBe(0)

    const fresh = reopen()
    expect(await fresh.runsUsed(mandateId)).toBe(1)
    expect(await fresh.claimRun(mandateId, 2)).toEqual({ allowed: true, runs: 1 })
  })

  it('drops malformed run counts on load instead of refusing the store', async () => {
    const { store, dir } = makeStore()
    mkdirSync(join(dir, 'mandate-store'), { recursive: true })
    writeFileSync(
      join(dir, 'mandate-store', 'store.json'),
      JSON.stringify({
        version: 1,
        mandates: [],
        roleCards: [],
        runCounts: { good: 2, negative: -1, junk: 'x', zero: 0 }
      }),
      'utf8'
    )
    expect(await store.runsUsed('good')).toBe(2)
    expect(await store.runsUsed('zero')).toBe(0)
    expect(await store.runsUsed('negative')).toBe(0)
    expect(await store.runsUsed('junk')).toBe(0)
  })
})

describe('singleton', () => {
  it('exports one lazily-resolved shared instance', () => {
    expect(mandateStore).toBeInstanceOf(MandateStore)
    expect(new MandateStore()).toBeInstanceOf(MandateStore)
  })
})
