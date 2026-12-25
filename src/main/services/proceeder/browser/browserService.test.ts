import { describe, expect, it } from 'vitest'
import type { ConfirmRequest, ConfirmerPort } from '@shared/proceeder/core'
import {
  DEFAULT_HEADED_PARTITION,
  headedPartitionForVault,
  sanitizeVaultSlug,
  type BrowserTierEvent
} from '@shared/proceeder/browser'
import { BrowserService } from './browserService'
import {
  FakeHeadedHost,
  FakeHeadless,
  type FakeHeadedBrowserHost,
  type FakeHeadlessBrowser
} from './fakeBrowser'

function allowAllConfirmer(): ConfirmerPort & { kinds: string[] } {
  const kinds: string[] = []
  return {
    kinds,
    confirm: async (req) => {
      kinds.push(req.kind)
      return true
    }
  }
}

function denyAllConfirmer(): ConfirmerPort & { kinds: string[] } {
  const kinds: string[] = []
  return {
    kinds,
    confirm: async (req) => {
      kinds.push(req.kind)
      return false
    }
  }
}

function makeService(opts?: {
  headless?: FakeHeadlessBrowser
  headed?: FakeHeadedBrowserHost
  confirmer?: ConfirmerPort
  blocker?: { blockReason(): string | null }
  events?: BrowserTierEvent[]
}): { service: BrowserService; headless: FakeHeadlessBrowser; headed: FakeHeadedBrowserHost } {
  const headless = opts?.headless ?? new FakeHeadless()
  const headed = opts?.headed ?? new FakeHeadedHost()
  const events = opts?.events ?? []
  const service = new BrowserService({
    headless,
    headed: opts?.headed === undefined ? headed : opts.headed,
    confirmer: opts?.confirmer ?? denyAllConfirmer(),
    ...(opts?.blocker ? { blocker: opts.blocker } : {}),
    onEvent: (event) => events.push(event)
  })
  return { service, headless, headed }
}

describe('BrowserService routing', () => {
  it('search never touches the headed tier', async () => {
    const events: BrowserTierEvent[] = []
    const { service, headless, headed } = makeService({ events })
    const page = await service.search({ query: 'proceeder docs' })
    expect(page.results).toHaveLength(2)
    expect(page.provider).toBe('duckduckgo')
    expect(headless.searchCalls).toHaveLength(1)
    expect(headless.searchCalls[0]?.query).toBe('proceeder docs')
    expect(headed.calls).toEqual([])
    expect(service.counts).toEqual({ searches: 1, opens: 0, acts: 0 })
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'search', tier: 'headless', results: 2 })
    )
  })

  it('non-interactive open reads headless and never touches headed', async () => {
    const { service, headless, headed } = makeService()
    const snapshot = await service.open('https://example.com/proceeder')
    expect(snapshot.title).toBe('Proceeder home')
    expect(headless.openCalls).toEqual(['https://example.com/proceeder'])
    expect(headed.calls).toEqual([])
    expect(service.counts.opens).toBe(1)
  })

  it('interactive (login) open navigates headed only and never touches headless', async () => {
    const { service, headless, headed } = makeService()
    const snapshot = await service.open('https://example.com/app', { interactive: true })
    expect(snapshot.title).toBe('Example app')
    expect(headed.openCalls).toEqual(['https://example.com/app'])
    expect(headless.calls).toEqual([])
    expect(service.counts.opens).toBe(1)
  })

  it('a login-wall headed snapshot emits a handoff event', async () => {
    const events: BrowserTierEvent[] = []
    const { service } = makeService({ events })
    // Default fake headed snapshot contains a Password element.
    await service.open('https://example.com/login', { interactive: true })
    expect(events.some((e) => e.type === 'handoff')).toBe(true)
  })

  it('headed absent: interactive open and act throw typed unavailable; search still works', async () => {
    const headless = new FakeHeadless()
    const service = new BrowserService({ headless, confirmer: denyAllConfirmer() })
    await expect(service.open('https://example.com/app', { interactive: true })).rejects.toMatchObject({
      code: 'browser/unavailable'
    })
    await expect(service.act({ action: 'click', ref: 'e0' })).rejects.toMatchObject({
      code: 'browser/unavailable'
    })
    const page = await service.search({ query: 'still works' })
    expect(page.results.length).toBeGreaterThan(0)
    expect(headless.searchCalls).toHaveLength(1)
  })

  it('rejects non-http(s) and empty requests with typed errors', async () => {
    const { service, headed } = makeService()
    await expect(service.open('file:///etc/passwd')).rejects.toMatchObject({ code: 'browser/invalid-request' })
    await expect(service.search({ query: '  ' })).rejects.toMatchObject({ code: 'browser/invalid-request' })
    await expect(service.act({ action: 'fill', ref: 'e0' })).rejects.toMatchObject({
      code: 'browser/invalid-request'
    })
    await expect(service.act({ action: 'click', ref: 'e99' })).rejects.toMatchObject({
      code: 'browser/invalid-request'
    })
    expect(headed.actCalls).toEqual([])
  })
})

describe('BrowserService act gates', () => {
  it('password fill is blocked as a handoff and never reaches the headed host', async () => {
    const events: BrowserTierEvent[] = []
    const confirmer = allowAllConfirmer()
    const { service, headed } = makeService({ confirmer, events })
    await service.open('https://example.com/login', { interactive: true })
    const error = await service
      .act({ action: 'fill', ref: 'e1', value: 'hunter2-secret' })
      .then(
        () => null,
        (e: unknown) => e
      )
    expect(error).toMatchObject({ code: 'browser/handoff-required' })
    expect((error as Error).message).toContain('visible browser window')
    expect(headed.actCalls).toEqual([])
    expect(confirmer.kinds).toEqual([])
    expect(service.counts.acts).toBe(0)
    expect(events.filter((e) => e.type === 'blocked')).toHaveLength(1)
    // The secret value never appears in any event.
    expect(JSON.stringify(events)).not.toContain('hunter2-secret')
  })

  it('password click is blocked the same way', async () => {
    const { service, headed } = makeService({ confirmer: allowAllConfirmer() })
    await service.open('https://example.com/login', { interactive: true })
    await expect(service.act({ action: 'click', ref: 'e1' })).rejects.toMatchObject({
      code: 'browser/handoff-required'
    })
    expect(headed.actCalls).toEqual([])
  })

  it('pay submit without confirmer approval is blocked and never actuated', async () => {
    const confirmer = denyAllConfirmer()
    const { service, headed } = makeService({ confirmer })
    await service.open('https://example.com/checkout', { interactive: true })
    await expect(service.act({ action: 'submit', ref: 'e2' })).rejects.toMatchObject({
      code: 'browser/blocked'
    })
    expect(confirmer.kinds).toEqual(['pay'])
    expect(headed.actCalls).toEqual([])
    expect(service.counts.acts).toBe(0)
  })

  it('pay submit proceeds after confirmer approval (kind pay)', async () => {
    const confirmer = allowAllConfirmer()
    const { service, headed } = makeService({ confirmer })
    await service.open('https://example.com/checkout', { interactive: true })
    const snapshot = await service.act({ action: 'submit', ref: 'e2' })
    expect(snapshot.url).toBeTruthy()
    expect(confirmer.kinds).toEqual(['pay'])
    expect(headed.actCalls).toEqual([{ action: 'submit', ref: 'e2' }])
    expect(service.counts.acts).toBe(1)
  })

  it('send submit is confirmer-gated with kind send; deny blocks', async () => {
    const confirmer = denyAllConfirmer()
    const { service, headed } = makeService({ confirmer })
    await service.open('https://example.com/mail', { interactive: true })
    await expect(service.act({ action: 'submit', ref: 'e3' })).rejects.toMatchObject({
      code: 'browser/blocked'
    })
    expect(confirmer.kinds).toEqual(['send'])
    expect(headed.actCalls).toEqual([])
  })

  it('bare submit action (no ref) is still confirmer-gated as send', async () => {
    const confirmer = allowAllConfirmer()
    const { service, headed } = makeService({ confirmer })
    await service.open('https://example.com/form', { interactive: true })
    await service.act({ action: 'submit' })
    expect(confirmer.kinds).toEqual(['send'])
    expect(headed.actCalls).toEqual([{ action: 'submit' }])
  })

  it('confirmer failure fails closed (blocked, nothing actuated)', async () => {
    const confirmer: ConfirmerPort = {
      confirm: async () => {
        throw new Error('ui gone')
      }
    }
    const { service, headed } = makeService({ confirmer })
    await service.open('https://example.com/mail', { interactive: true })
    await expect(service.act({ action: 'click', ref: 'e3' })).rejects.toMatchObject({
      code: 'browser/blocked'
    })
    expect(headed.actCalls).toEqual([])
  })

  it('normal fill on a search box needs no confirmer and counts as an act', async () => {
    const confirmer = denyAllConfirmer()
    const { service, headed } = makeService({ confirmer })
    await service.open('https://example.com/app', { interactive: true })
    const snapshot = await service.act({ action: 'fill', ref: 'e0', value: 'quarterly budget' })
    expect(snapshot.title).toBeTruthy()
    expect(confirmer.kinds).toEqual([])
    expect(headed.actCalls).toEqual([{ action: 'fill', ref: 'e0', value: 'quarterly budget' }])
    expect(service.counts.acts).toBe(1)
  })

  it('blocker refuses acts but reads (search/open) still work', async () => {
    const blocker = { blockReason: () => 'A person has control of the desktop.' }
    const { service, headless, headed } = makeService({ blocker, confirmer: allowAllConfirmer() })
    const page = await service.search({ query: 'reads allowed' })
    expect(page.results.length).toBeGreaterThan(0)
    const snapshot = await service.open('https://example.com/proceeder')
    expect(snapshot.title).toBe('Proceeder home')
    expect(headless.openCalls).toHaveLength(1)
    await expect(service.act({ action: 'fill', ref: 'e0', value: 'x' })).rejects.toMatchObject({
      code: 'browser/blocked'
    })
    await expect(service.act({ action: 'click', ref: 'e0' })).rejects.toMatchObject({
      code: 'browser/blocked'
    })
    expect(headed.actCalls).toEqual([])
    expect(service.counts.acts).toBe(0)
  })

  it('act on an OTP-named element is a handoff block', async () => {
    const headed = new FakeHeadedHost({
      snapshot: {
        url: 'https://example.com/verify',
        title: 'Verify',
        text: 'Enter the code.',
        elements: [{ ref: 'e0', role: 'textbox', name: 'One-time passcode (OTP)' }]
      }
    })
    const { service } = makeService({ headed, confirmer: allowAllConfirmer() })
    await service.open('https://example.com/verify', { interactive: true })
    await expect(service.act({ action: 'fill', ref: 'e0', value: '123456' })).rejects.toMatchObject({
      code: 'browser/handoff-required'
    })
    expect(headed.actCalls).toEqual([])
  })

  it('close() closes the headed host and emits a closed event', async () => {
    const events: BrowserTierEvent[] = []
    const { service, headed } = makeService({ events })
    await service.close()
    expect(headed.closeCallCount).toBe(1)
    expect(events).toContainEqual({ type: 'closed', tier: 'headed' })
  })
})

describe('BrowserService batch act', () => {
  it('happy path: host batch runs entries in order, top-level fields ignored', async () => {
    const events: BrowserTierEvent[] = []
    const confirmer = allowAllConfirmer()
    const { service, headed } = makeService({ confirmer, events })
    await service.open('https://example.com/app', { interactive: true })
    const snapshot = await service.act({
      // Top-level submit/payish fields must be IGNORED when actions present.
      action: 'submit',
      ref: 'e2',
      actions: [
        { action: 'fill', ref: 'e0', value: 'quarterly budget' },
        { action: 'click', ref: 'e4' },
        { action: 'press', ref: 'e0', key: 'Enter' }
      ]
    })
    expect(snapshot.title).toBeTruthy()
    expect(headed.batchCalls).toEqual([
      [
        { action: 'fill', ref: 'e0', value: 'quarterly budget' },
        { action: 'click', ref: 'e4' },
        { action: 'press', ref: 'e0', key: 'Enter' }
      ]
    ])
    expect(headed.actCalls).toEqual([])
    expect(confirmer.kinds).toEqual([])
    expect(service.counts.acts).toBe(3)
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'batch', tier: 'headed', count: 3, mode: 'batch' })
    )
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'act', tier: 'headed', mode: 'batch', count: 3 })
    )
    expect(JSON.stringify(events)).not.toContain('quarterly budget')
  })

  it('password entry anywhere blocks the WHOLE batch with zero execution', async () => {
    const events: BrowserTierEvent[] = []
    const confirmer = allowAllConfirmer()
    const { service, headed } = makeService({ confirmer, events })
    await service.open('https://example.com/login', { interactive: true })
    const error = await service
      .act({
        actions: [
          { action: 'fill', ref: 'e0', value: 'perfectly-safe-search' },
          { action: 'fill', ref: 'e1', value: 'pw-secret-xyz' }
        ]
      })
      .then(
        () => null,
        (e: unknown) => e
      )
    expect(error).toMatchObject({ code: 'browser/handoff-required' })
    expect((error as Error).message).toContain('visible browser window')
    expect(headed.batchCalls).toEqual([])
    expect(headed.actCalls).toEqual([])
    expect(confirmer.kinds).toEqual([])
    expect(service.counts.acts).toBe(0)
    expect(events.filter((e) => e.type === 'blocked')).toHaveLength(1)
    expect(events.some((e) => e.type === 'handoff')).toBe(true)
    expect(JSON.stringify(events)).not.toContain('pw-secret-xyz')

    // Password click anywhere in a batch blocks the same way.
    await expect(
      service.act({
        actions: [
          { action: 'click', ref: 'e0' },
          { action: 'click', ref: 'e1' }
        ]
      })
    ).rejects.toMatchObject({ code: 'browser/handoff-required' })
    expect(headed.batchCalls).toEqual([])
    expect(headed.actCalls).toEqual([])
  })

  it('pay submit anywhere: confirmer asked ONCE for the batch; deny = zero execution', async () => {
    const requests: ConfirmRequest[] = []
    const confirmer: ConfirmerPort = {
      confirm: async (req) => {
        requests.push(req)
        return false
      }
    }
    const { service, headed } = makeService({ confirmer })
    await service.open('https://example.com/checkout', { interactive: true })
    await expect(
      service.act({
        actions: [
          { action: 'fill', ref: 'e4', value: 'batch-fill-value-777' },
          { action: 'submit', ref: 'e2' }
        ]
      })
    ).rejects.toMatchObject({ code: 'browser/blocked' })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ kind: 'pay' })
    expect(requests[0]?.summary).toContain('2 actions')
    expect(requests[0]?.summary).toContain('fill')
    expect(requests[0]?.summary).toContain('submit')
    expect(requests[0]?.summary).not.toContain('batch-fill-value-777')
    expect(headed.batchCalls).toEqual([])
    expect(headed.actCalls).toEqual([])
    expect(service.counts.acts).toBe(0)
  })

  it('pay submit anywhere proceeds after one approval for the whole batch', async () => {
    const requests: ConfirmRequest[] = []
    const confirmer: ConfirmerPort = {
      confirm: async (req) => {
        requests.push(req)
        return true
      }
    }
    const { service, headed } = makeService({ confirmer })
    await service.open('https://example.com/checkout', { interactive: true })
    await service.act({
      actions: [
        { action: 'fill', ref: 'e4', value: 'hello' },
        { action: 'submit', ref: 'e2' }
      ]
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.kind).toBe('pay')
    expect(headed.batchCalls).toEqual([
      [
        { action: 'fill', ref: 'e4', value: 'hello' },
        { action: 'submit', ref: 'e2' }
      ]
    ])
    expect(service.counts.acts).toBe(2)
  })

  it('blocker refuses the batch first: zero execution, confirmer untouched', async () => {
    const confirmer = allowAllConfirmer()
    const blocker = { blockReason: () => 'A person has control of the desktop.' }
    const { service, headed } = makeService({ blocker, confirmer })
    await service.open('https://example.com/app', { interactive: true })
    await expect(
      service.act({
        actions: [
          { action: 'fill', ref: 'e0', value: 'x' },
          { action: 'submit', ref: 'e2' }
        ]
      })
    ).rejects.toMatchObject({ code: 'browser/blocked' })
    expect(headed.batchCalls).toEqual([])
    expect(headed.actCalls).toEqual([])
    expect(confirmer.kinds).toEqual([])
    expect(service.counts.acts).toBe(0)
  })

  it('sequential fallback when the host lacks batch: ordered acts + honest events', async () => {
    const events: BrowserTierEvent[] = []
    const headed = new FakeHeadedHost({ enableBatch: false })
    expect(headed.batch).toBeUndefined()
    const { service } = makeService({ headed, events })
    await service.open('https://example.com/app', { interactive: true })
    await service.act({
      actions: [
        { action: 'fill', ref: 'e0', value: 'sequential-value' },
        { action: 'click', ref: 'e4' }
      ]
    })
    expect(headed.batchCalls).toEqual([])
    expect(headed.actCalls).toEqual([
      { action: 'fill', ref: 'e0', value: 'sequential-value' },
      { action: 'click', ref: 'e4' }
    ])
    expect(service.counts.acts).toBe(2)
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'batch', mode: 'sequential-fallback', count: 2 })
    )
    expect(
      events.filter((e) => e.type === 'act' && e.mode === 'sequential-fallback')
    ).toHaveLength(2)
  })

  it('rejects malformed batches before any execution', async () => {
    const { service, headed } = makeService({ confirmer: allowAllConfirmer() })
    await service.open('https://example.com/app', { interactive: true })
    await expect(service.act({ actions: [] })).rejects.toMatchObject({
      code: 'browser/invalid-request'
    })
    await expect(
      service.act({
        actions: Array.from({ length: 21 }, () => ({ action: 'click' as const, ref: 'e0' }))
      })
    ).rejects.toMatchObject({ code: 'browser/invalid-request' })
    await expect(
      service.act({ actions: [{ action: 'fill', ref: 'e0' }] })
    ).rejects.toMatchObject({ code: 'browser/invalid-request' })
    // Unknown ref in the SECOND entry still executes nothing.
    await expect(
      service.act({
        actions: [
          { action: 'click', ref: 'e0' },
          { action: 'click', ref: 'e99' }
        ]
      })
    ).rejects.toMatchObject({ code: 'browser/invalid-request' })
    expect(headed.batchCalls).toEqual([])
    expect(headed.actCalls).toEqual([])
    expect(service.counts.acts).toBe(0)
  })

  it('single press act works and requires a key', async () => {
    const { service, headed } = makeService()
    await service.open('https://example.com/app', { interactive: true })
    await service.act({ action: 'press', ref: 'e0', key: 'Enter' })
    expect(headed.actCalls).toEqual([{ action: 'press', ref: 'e0', key: 'Enter' }])
    await expect(service.act({ action: 'press', ref: 'e0' })).rejects.toMatchObject({
      code: 'browser/invalid-request'
    })
    expect(headed.actCalls).toHaveLength(1)
  })
})

describe('BrowserService verifyAuth', () => {
  it('marker logic via fake: case-sensitive substring, empty marker false', async () => {
    const { service, headed } = makeService()
    await service.open('https://example.com/app', { interactive: true })
    // Default fake headed text: 'Example app. Search, sign in, or pay.'
    await expect(service.verifyAuth('Example app')).resolves.toBe(true)
    await expect(service.verifyAuth('example app')).resolves.toBe(false)
    await expect(service.verifyAuth('Sign out')).resolves.toBe(false)
    await expect(service.verifyAuth('')).resolves.toBe(false)
    expect(headed.verifyAuthCalls).toContain('Example app')
  })

  it('canned fake verifyAuth wins over page text', async () => {
    const headed = new FakeHeadedHost({ verifyAuth: false })
    const { service } = makeService({ headed })
    await service.open('https://example.com/app', { interactive: true })
    await expect(service.verifyAuth('Example app')).resolves.toBe(false)
    headed.setVerifyAuth(true)
    await expect(service.verifyAuth('not on the page')).resolves.toBe(true)
    await expect(service.verifyAuth('')).resolves.toBe(false)
  })

  it('falls back to snapshot text when the host has no verifyAuth', async () => {
    const headed = new FakeHeadedHost({
      snapshot: {
        url: 'https://example.com/home',
        title: 'Home',
        text: 'Welcome back, Ada. Sign out',
        elements: [{ ref: 'e0', role: 'button', name: 'Sign out' }]
      }
    })
    Object.defineProperty(headed, 'verifyAuth', { value: undefined })
    const { service } = makeService({ headed })
    await service.open('https://example.com/home', { interactive: true })
    await expect(service.verifyAuth('Ada')).resolves.toBe(true)
    await expect(service.verifyAuth('ada')).resolves.toBe(false)
    await expect(service.verifyAuth('Grace')).resolves.toBe(false)
  })

  it('no headed host: verifyAuth fails closed to false', async () => {
    const service = new BrowserService({ headless: new FakeHeadless() })
    await expect(service.verifyAuth('anything')).resolves.toBe(false)
    await expect(service.verifyAuth('')).resolves.toBe(false)
  })
})

describe('headed partition naming', () => {
  it('defaults and per-vault partitions', () => {
    expect(DEFAULT_HEADED_PARTITION).toBe('persist:proceeder-headed')
    expect(headedPartitionForVault('personal')).toBe('persist:proceeder-headed-personal')
    expect(headedPartitionForVault('work')).toBe('persist:proceeder-headed-work')
  })

  it('sanitizes hostile vault names (../evil -> safe slug)', () => {
    expect(sanitizeVaultSlug('../evil')).toBe('evil')
    expect(headedPartitionForVault('../evil')).toBe('persist:proceeder-headed-evil')
    expect(headedPartitionForVault('../../etc/passwd')).toBe(
      'persist:proceeder-headed-etc-passwd'
    )
    expect(headedPartitionForVault('My Vault!')).toBe('persist:proceeder-headed-my-vault')
    expect(headedPartitionForVault('')).toBe('persist:proceeder-headed-default')
    expect(headedPartitionForVault('   ')).toBe('persist:proceeder-headed-default')
    const long = headedPartitionForVault('a'.repeat(200))
    expect(long).toBe(`persist:proceeder-headed-${'a'.repeat(32)}`)
    expect(long).not.toMatch(/\.|\/|\\|\s/)
  })
})
